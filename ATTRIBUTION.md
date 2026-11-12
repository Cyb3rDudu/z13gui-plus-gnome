# Attribution

This NG variant reuses UI code and stylesheet from
[wabibito/z13-control](https://github.com/wabibito/z13-control) shell
extension, release v0.1.3 (`z13-control@z13control.github.io`).

- `extension.upstream.js` — unmodified copy of the upstream `extension.js`
  (Copyright 2026 NA Research, Apache License 2.0).
- `stylesheet.css` — derived from the upstream stylesheet.

Both are licensed under the Apache License, Version 2.0:
http://www.apache.org/licenses/LICENSE-2.0

The backend binding was replaced: this variant talks to the
`z13ctl-plus` daemon (https://github.com/aic0d3r/z13ctl-plus) over its
Unix socket instead of the z13-control D-Bus daemon.
