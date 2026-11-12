// z13gui-plus-gnome — main entry point (z13gui-plus-gnome@aic0d3r.local).
//
// Owns the Z13Backend lifecycle and the ported panel indicator
// (indicator.js). The UI speaks normalized models + intent names only.
//
// enable() is written so a failure at any step still leaves the extension
// disable-able: every resource created before the failing step is tracked
// and released by disable().

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Z13Backend } from './backend.js';
import { Z13Indicator } from './indicator.js';

export default class Z13NGExtension extends Extension {
    enable() {
        this._indicator = null;
        this._backend = null;
        this._menuOpenId = 0;

        // Indicator first: it must exist before the backend can push into it.
        this._indicator = new Z13Indicator({
            sendIntent: (name, args) => this._sendIntent(name, args),
            onMenuOpen: open => this._backend?.setMenuOpen(open),
            extensionPath: this.path,
        });
        Main.panel.addToStatusArea('z13gui-plus-gnome', this._indicator);

        this._backend = new Z13Backend({
            onModel: model => {
                if (model) this._indicator.update(model);
                else this._indicator.setOffline();
            },
            onEvent: event => {
                if (event === 'gui-toggle') this._indicator.menu.toggle();
            },
            onError: text => this._indicator.showError(text),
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

    /** Action from the UI: send it and show failures visibly. */
    async _sendIntent(name, args) {
        const result = await this._backend.sendIntent(name, args);
        if (typeof result === 'string' && result.startsWith('error:'))
            this._indicator.showError(result.slice('error:'.length));
        else if (result === 'offline')
            this._indicator.showError('z13ctl-plus daemon is not running');
        return result;
    }
}
