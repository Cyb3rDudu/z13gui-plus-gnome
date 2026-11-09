// Z13 Control NG — main entry point (z13ctl-ng@aic0d3r.local).
//
// Thin shell: owns the Z13Backend lifecycle and the panel indicator.
// The UI itself is ported from wabibito/z13-control v0.1.3
// (Apache-2.0, see ATTRIBUTION.md) in ng/ui.js and speaks exclusively in
// normalized models and intent names — never wire formats.
//
// style-class names are prefixed z13ng- (stylesheet.css).

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Z13Backend } from './backend.js';
import { Z13Indicator } from './ui.js';

export default class Z13NGExtension extends Extension {
    enable() {
        this._indicator = new Z13Indicator({
            sendIntent: (name, args) => this._backend.sendIntent(name, args),
        });
        Main.panel.addToStatusArea('z13ctl-ng', this._indicator);

        this._backend = new Z13Backend({
            onModel: model => {
                if (model) this._indicator.update(model);
                else this._indicator.setOffline();
            },
            onEvent: event => {
                if (event === 'gui-toggle') this._indicator.menu.toggle();
            },
        });
        this._backend.start();
    }

    disable() {
        // Backend first: stops callbacks, then frees connection + timers.
        this._backend?.destroy();
        this._backend = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
