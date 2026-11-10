// ng/overview.js — Overview tiles for the ported menu.
//
// The tile *widgets* (Tile, SensorsCard, CoreStrip, Bar) are ported verbatim
// in ng/widgets.js. This module adapts the upstream tile *data layer*
// (extension.upstream.js DEFAULT_LAYOUT / TILE_KINDS / readTile) to the
// z13ctl-plus telemetry model (ng/model.js normalizeTelemetry): that daemon
// reports flat APU values (cpu/gpu temp+util+clock, fan RPMs, NPU block,
// battery), not the per-device sensor lists of the old z13-control daemon.
// Tiles with no data source here are simply not offered.

import { fmt, has, joined, ratio, mhzText, cpuIcon, npuIcon, scienceIcon,
    ramIcon, speedIcon, fanIcon } from './widgets.js';

const TEMP_MAX = 100;    // upstream: ring full at Tjmax
const POWER_MAX = 93;    // upstream: highest fast-boost limit
const FAN_MAX_RPM = 6500;

export const tempLevel = t => (t === null || t === undefined ? 0 : t >= 90 ? 2 : t >= 75 ? 1 : 0);
export const loadLevel = pct => (pct === null || pct === undefined ? 0 : pct >= 95 ? 1 : 0);

const tempText = v => (has(v) ? `${Math.round(v)}°` : '—');
const pctText = v => fmt(v, '%');

// Tiles the z13ctl-plus telemetry can fill, in the upstream's overview order
// (subset — 'memory', 'gpu_mem', 'model_room', 'gpu_apps', 'sensors' have no
// data source in this daemon and are not offered).
export const DEFAULT_LAYOUT = ['temp', 'power', 'fans', 'battery', 'cpu', 'gpu', 'npu'];

// kind -> {icon, caption, read(model) -> [value, fraction|null, level, detail]}
export const TILE_KINDS = {
    temp: {
        icon: 'power-profile-performance-symbolic', caption: 'CPU temp (Tctl)',
        read: m => [tempText(m.telemetry.cpuTemp), ratio(m.telemetry.cpuTemp ?? 0, TEMP_MAX),
            tempLevel(m.telemetry.cpuTemp),
            joined(has(m.telemetry.gpuTemp) ? `GPU ${tempText(m.telemetry.gpuTemp)}` : '', 'k10temp Tctl')],
    },
    power: {
        icon: speedIcon, caption: 'Package power',
        read: m => {
            const w = m.telemetry.apuPowerW;
            const gpu = m.telemetry.gpuPowerW;
            return [fmt(w, ' W', 1), ratio(w ?? 0, POWER_MAX), 0,
                joined(has(gpu) ? `GPU ${fmt(gpu, ' W', 1)}` : '',
                    m.powerSource ? `on ${m.powerSource}` : '')];
        },
    },
    fans: {
        icon: fanIcon, caption: 'Fans',
        read: m => {
            const {cpuFanRPM, gpuFanRPM, fansAvailable} = m.telemetry;
            if (!fansAvailable || (!has(cpuFanRPM) && !has(gpuFanRPM)))
                return ['—', null, 0, ''];
            const top = Math.max(cpuFanRPM ?? 0, gpuFanRPM ?? 0);
            return [`${top} rpm`, ratio(top, FAN_MAX_RPM), 0,
                joined(has(cpuFanRPM) ? `CPU ${cpuFanRPM}` : '', has(gpuFanRPM) ? `GPU ${gpuFanRPM}` : '')];
        },
    },
    battery: {
        icon: 'battery-good-symbolic', caption: 'Battery',
        read: m => {
            const b = m.telemetry.battery;
            if (!b || !has(b.percent))
                return ['—', null, 0, ''];
            const low = b.percent <= 15 && !b.charging ? 2 : 0;
            return [pctText(b.percent), b.percent / 100, low,
                joined(b.status, has(b.powerW) ? `${fmt(b.powerW, ' W', 1)}` : '',
                    has(b.thresholdPct) ? `stops at ${b.thresholdPct}%` : '')];
        },
    },
    cpu: {
        icon: cpuIcon, caption: 'CPU',
        read: m => [pctText(m.telemetry.cpuUtil), ratio(m.telemetry.cpuUtil ?? 0, 100),
            loadLevel(m.telemetry.cpuUtil), mhzText(m.telemetry.cpuClockMHz)],
    },
    gpu: {
        icon: scienceIcon, caption: 'GPU',
        read: m => [pctText(m.telemetry.gpuUtil), ratio(m.telemetry.gpuUtil ?? 0, 100),
            loadLevel(m.telemetry.gpuUtil), mhzText(m.telemetry.gpuClockMHz)],
    },
    npu: {
        icon: npuIcon, caption: 'NPU',
        read: m => {
            const npu = m.telemetry.npu;
            if (!npu)
                return ['—', null, 0, ''];
            return [pctText(npu.util), ratio(npu.util ?? 0, 100), 0,
                joined(mhzText(npu.clockMHz), has(npu.powerW) ? `${fmt(npu.powerW, ' W', 1)}` : '')];
        },
    },
};

export function drawable(key) {
    return Object.hasOwn(TILE_KINDS, key);
}

/** readTile for our model; invalid keys degrade to an empty tile. */
export function readTile(key, model) {
    const spec = TILE_KINDS[key];
    if (!spec || !model)
        return ['—', null, 0, ''];
    return spec.read(model);
}

export function tileCaption(key) {
    return TILE_KINDS[key]?.caption ?? key;
}

export function tileIcon(key) {
    const icon = TILE_KINDS[key]?.icon;
    return typeof icon === 'function' ? icon() : (icon ?? 'dialog-information-symbolic');
}

export const npuPresent = model => model?.telemetry?.npu != null;

export const TEMP_MAX_WATTS = POWER_MAX; // re-export for the power ring
export {TEMP_MAX, POWER_MAX};
