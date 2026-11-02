// Fan-curve chart editor — 1:1 port of z13gui-plus internal/gui/tdp.go
// fanCurveEditor, drawn on a Clutter.Canvas (St has no DrawingArea).
//
// Logic ported verbatim: coordinate mapping (35–105 °C / 0–255 PWM),
// hitTest (20 px tolerance), enforceConstraints (strictly increasing temps,
// non-decreasing PWM, cascade forward/backward), draw() margins & layers.
//
// Exported builder (no GObject subclassing, ui.js convention):
//   makeCurveEditor({ width, height, onDirty }) →
//     { actor, setPoints, setApuTemp, setInteractive }

import Cairo from 'gi://cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import St from 'gi://St';

const N_POINTS = 8;
const TEMP_MIN = 35, TEMP_MAX = 105;
const TOLERANCE = 20.0;

// Chart margins (tdp.go draw()).
const LEFT_MARGIN = 36.0, BOTTOM_MARGIN = 20.0, TOP_MARGIN = 8.0, RIGHT_MARGIN = 8.0;

/** Default curve (tdp.go defaultFanCurve). */
export function defaultFanCurve() {
    return [
        { temp: 35, pwm: 0 },
        { temp: 45, pwm: 25 },
        { temp: 50, pwm: 50 },
        { temp: 60, pwm: 80 },
        { temp: 70, pwm: 120 },
        { temp: 80, pwm: 170 },
        { temp: 90, pwm: 220 },
        { temp: 100, pwm: 255 },
    ];
}

/** Interpolated PWM at a temperature (tdp.go fanPWMAtTemp). */
export function fanPWMAtTemp(points, temp) {
    if (temp <= points[0].temp)
        return points[0].pwm;
    let pwm = points[0].pwm;
    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1], next = points[i];
        if (temp <= next.temp) {
            const span = next.temp - prev.temp;
            if (span > 0)
                pwm = prev.pwm + (temp - prev.temp) / span * (next.pwm - prev.pwm);
            break;
        }
        pwm = next.pwm;
    }
    return Math.round(pwm);
}

/** "temp:pwm,..." wire format (tdp.go curveString). */
export function curveString(points) {
    return points.map(p => `${p.temp}:${p.pwm}`).join(',');
}

// roG-dark accent (matches the GTK palette in tdp.go: 0.8, 0.1, 0.1).
const ACCENT = [0.85, 0.11, 0.15];

export function makeCurveEditor({ width = 380, height = 200, onDirty = null } = {}) {
    let points = defaultFanCurve();
    let savedPoints = points.map(p => ({ ...p }));
    let dragging = -1;
    let hovered = -1;
    let interactive = true;
    let apuTemp = 0;
    let chartX = 0, chartY = 0, chartW = 1, chartH = 1;

    const actor = new St.BoxLayout({
        vertical: true,
        width,
        height,
        reactive: true,
        style_class: 'z13-curve',
    });

    // Clutter.Canvas is gone in Clutter 18 (GNOME 50): draw into a Cairo
    // ImageSurface and push the pixels through St.ImageContent.set_bytes
    // (the pattern used by e.g. the AppIndicator extension). Rendering is
    // synchronous on invalidate(); content.invalidate() triggers the repaint.
    let imageContent = null;
    const renderSurface = () => {
        const w = Math.max(1, Math.round(actor.width));
        const h = Math.max(1, Math.round(actor.height));
        if (w < 2 || h < 2)
            return false;

        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h);
        const cr = new Cairo.Context(surface);
        draw(cr, w, h);
        cr.$dispose();
        surface.flush();

        if (!imageContent) {
            imageContent = new St.ImageContent({
                preferredWidth: w,
                preferredHeight: h,
            });
            actor.set_content(imageContent);
        }
        const backend = global.stage?.context?.get_backend?.();
        const coglCtx = backend?.get_cogl_context?.();
        // set_bytes gained a leading CoglContext argument in GNOME 48.
        if (imageContent.set_bytes.length === 6)
            imageContent.set_bytes(coglCtx ?? null,
                GLib.Bytes.new(surface.get_data()),
                Cogl.PixelFormat.ARGB_8888, w, h, surface.get_stride());
        else
            imageContent.set_bytes(
                GLib.Bytes.new(surface.get_data()),
                Cogl.PixelFormat.ARGB_8888, w, h, surface.get_stride());
        imageContent.invalidate();
        surface.$dispose();
        return true;
    };

    // Render once the actor is allocated; invalidate() re-renders later.
    let allocated = false;
    actor.connect('notify::allocation', () => {
        if (!allocated && renderSurface())
            allocated = true;
    });
    const invalidate = () => {
        renderSurface();
    };

    // ── coordinate mapping (tdp.go) ──
    const tempToX = temp => chartX + (temp - TEMP_MIN) / 70.0 * chartW;
    const pwmToY = pwm => chartY + chartH - pwm / 255.0 * chartH;
    const xToTemp = x =>
        Math.min(Math.max(TEMP_MIN + Math.round((x - chartX) / chartW * 70.0), TEMP_MIN), TEMP_MAX);
    const yToPWM = y =>
        Math.min(Math.max(Math.round((chartY + chartH - y) / chartH * 255.0), 0), 255);

    const hitTest = (x, y) => {
        let best = -1;
        let bestDist = TOLERANCE * TOLERANCE;
        for (let i = 0; i < points.length; i++) {
            const dx = x - tempToX(points[i].temp);
            const dy = y - pwmToY(points[i].pwm);
            const d = dx * dx + dy * dy;
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        }
        return best;
    };

    /** Constraints (tdp.go enforceConstraints), ported verbatim. */
    const enforceConstraints = idx => {
        points[idx].temp = Math.min(Math.max(points[idx].temp, TEMP_MIN + idx), TEMP_MAX - (N_POINTS - 1 - idx));
        points[idx].pwm = Math.min(Math.max(points[idx].pwm, 0), 255);

        for (let i = idx + 1; i < N_POINTS; i++)
            if (points[i].temp <= points[i - 1].temp)
                points[i].temp = points[i - 1].temp + 1;
        for (let i = idx - 1; i >= 0; i--)
            if (points[i].temp >= points[i + 1].temp)
                points[i].temp = points[i + 1].temp - 1;
        for (let i = idx + 1; i < N_POINTS; i++)
            if (points[i].pwm < points[i - 1].pwm)
                points[i].pwm = points[i - 1].pwm;
        for (let i = idx - 1; i >= 0; i--)
            if (points[i].pwm > points[i + 1].pwm)
                points[i].pwm = points[i + 1].pwm;
    };

    const isDirty = () =>
        points.some((p, i) => p.temp !== savedPoints[i].temp || p.pwm !== savedPoints[i].pwm);

    // ── draw (tdp.go draw(), same layers/order) ──
    function draw(cr, width, height) {
        chartX = LEFT_MARGIN;
        chartY = TOP_MARGIN;
        chartW = width - LEFT_MARGIN - RIGHT_MARGIN;
        chartH = height - TOP_MARGIN - BOTTOM_MARGIN;

        // Background transparent — CSS handles it.
        cr.setSourceRGBA(0, 0, 0, 0);
        cr.paint();

        // Grid.
        cr.setSourceRGBA(0.4, 0.4, 0.4, 0.3);
        cr.setLineWidth(0.5);
        for (const pct of [0, 25, 50, 75, 100]) {
            const y = pwmToY(pct / 100.0 * 255);
            cr.moveTo(chartX, y);
            cr.lineTo(chartX + chartW, y);
        }
        for (let temp = TEMP_MIN; temp <= TEMP_MAX; temp += 10) {
            const x = tempToX(temp);
            cr.moveTo(x, chartY);
            cr.lineTo(x, chartY + chartH);
        }
        cr.stroke();

        // Axis labels.
        cr.setSourceRGBA(0.6, 0.6, 0.6, 1);
        cr.setFontSize(9);
        for (const pct of [0, 25, 50, 75, 100]) {
            const y = pwmToY(pct / 100.0 * 255);
            cr.moveTo(2, y + 3);
            cr.showText(`${pct}%`);
        }
        for (let temp = 40; temp <= 100; temp += 20) {
            const x = tempToX(temp);
            cr.moveTo(x - 8, chartY + chartH + 14);
            cr.showText(`${temp}°`);
        }

        // APU temperature indicator (dashed).
        if (apuTemp >= TEMP_MIN && apuTemp <= TEMP_MAX) {
            const tx = tempToX(apuTemp);
            cr.setSourceRGBA(1, 1, 1, 0.4);
            cr.setLineWidth(1);
            cr.setDash([4, 3], 0);
            cr.moveTo(tx, chartY);
            cr.lineTo(tx, chartY + chartH);
            cr.stroke();
            cr.setDash([], 0);
        }

        // Filled area under the curve.
        cr.setSourceRGBA(ACCENT[0], ACCENT[1], ACCENT[2], 0.15);
        cr.moveTo(tempToX(points[0].temp), pwmToY(0));
        for (const p of points)
            cr.lineTo(tempToX(p.temp), pwmToY(p.pwm));
        cr.lineTo(tempToX(points[N_POINTS - 1].temp), pwmToY(0));
        cr.closePath();
        cr.fill();

        // Curve line.
        cr.setSourceRGBA(ACCENT[0], ACCENT[1], ACCENT[2], 1);
        cr.setLineWidth(2);
        for (let i = 0; i < points.length; i++) {
            const x = tempToX(points[i].temp), y = pwmToY(points[i].pwm);
            if (i === 0)
                cr.moveTo(x, y);
            else
                cr.lineTo(x, y);
        }
        cr.stroke();

        // Point circles (hovered/dragged get a highlight ring).
        for (let i = 0; i < points.length; i++) {
            const x = tempToX(points[i].temp), y = pwmToY(points[i].pwm);
            let radius = 6.0;
            if (i === dragging || i === hovered) {
                radius = 8.0;
                cr.setSourceRGBA(1, 1, 1, 0.6);
                cr.arc(x, y, radius + 2, 0, 2 * Math.PI);
                cr.stroke();
            }
            cr.setSourceRGBA(ACCENT[0], ACCENT[1], ACCENT[2], 1);
            cr.arc(x, y, radius, 0, 2 * Math.PI);
            cr.fill();
        }

        // Current operating point (interpolated along the curve).
        if (apuTemp >= TEMP_MIN && apuTemp <= TEMP_MAX) {
            cr.setSourceRGBA(1, 1, 1, 0.9);
            cr.setLineWidth(2);
            cr.arc(tempToX(apuTemp), pwmToY(fanPWMAtTemp(points, apuTemp)), 7, 0, 2 * Math.PI);
            cr.stroke();
        }
    }

    // ── input: drag points (GestureDrag → button/motion events) ──
    const toWidgetCoords = event => {
        const [ok, sx, sy] = event.get_coords();
        if (!ok)
            return null;
        const [tok, wx, wy] = actor.transform_stage_point(sx, sy);
        return tok ? [wx, wy] : null;
    };

    actor.connect('button-press-event', (a, event) => {
        if (!interactive)
            return Clutter.EVENT_PROPAGATE;
        const c = toWidgetCoords(event);
        if (!c)
            return Clutter.EVENT_PROPAGATE;
        const idx = hitTest(c[0], c[1]);
        if (idx < 0)
            return Clutter.EVENT_PROPAGATE;
        dragging = idx;
        invalidate();
        return Clutter.EVENT_STOP; // implicit pointer grab
    });

    actor.connect('motion-event', (a, event) => {
        if (!interactive)
            return Clutter.EVENT_PROPAGATE;
        const c = toWidgetCoords(event);
        if (!c)
            return Clutter.EVENT_PROPAGATE;
        if (dragging >= 0) {
            points[dragging].temp = xToTemp(c[0]);
            points[dragging].pwm = yToPWM(c[1]);
            enforceConstraints(dragging);
            invalidate();
            onDirty?.(isDirty());
            return Clutter.EVENT_STOP;
        }
        const prev = hovered;
        hovered = hitTest(c[0], c[1]);
        if (hovered !== prev)
            invalidate();
        return Clutter.EVENT_PROPAGATE;
    });

    actor.connect('button-release-event', () => {
        if (dragging >= 0) {
            dragging = -1;
            invalidate();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    return {
        actor,
        /** Load a curve (array of {temp, pwm}); marks it as the saved baseline. */
        setPoints(pts) {
            points = (pts ?? defaultFanCurve()).slice(0, N_POINTS).map(p => ({ ...p }));
            savedPoints = points.map(p => ({ ...p }));
            invalidate();
        },
        setApuTemp(temp) {
            apuTemp = temp | 0;
            invalidate();
        },
        setInteractive(on) {
            interactive = on;
            if (!on && dragging >= 0)
                dragging = -1;
            actor.reactive = on;
            invalidate();
        },
        getPoints: () => points.map(p => ({ ...p })),
        isDirty,
    };
}
