# Software shipped inside the Cartridge Zone app

| What | Used for | Licence |
| --- | --- | --- |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) (`llama-server`) | Running models | MIT. Its `LICENSE` file is in the app's `engine` folder. |
| [wireproxy](https://github.com/whyvl/wireproxy) | This computer's end of the phone's WireGuard tunnel | ISC. Copyright (c) Tsz Fung Wong. |
| [wireguard-go](https://git.zx2c4.com/wireguard-go/) and gVisor's network stack, built into wireproxy | WireGuard itself, in user space | MIT and Apache-2.0 |
| [Electron](https://www.electronjs.org/) | The app window | MIT. `LICENSE.electron.txt` and `LICENSES.chromium.html` are in the app's folder. |
| Barlow, Barlow Condensed, Bungee | The app's typefaces | SIL Open Font License 1.1 (`fonts/OFL-*.txt`) |

"WireGuard" is a registered trademark of Jason A. Donenfeld. Cartridge Zone is not affiliated with or endorsed by the WireGuard project.

ISC licence, as it applies to wireproxy:

Permission to use, copy, modify, and distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
