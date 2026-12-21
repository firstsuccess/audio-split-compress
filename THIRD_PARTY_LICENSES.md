# Third-party licenses

| Package | Version | Package license | Notices in the static distribution |
| --- | --- | --- | --- |
| MP4Box.js (`mp4box`) | 2.6.0 | BSD-3-Clause | `licenses/MP4Box-BSD-3-Clause.txt` |
| `@breezystack/lamejs` | 1.2.7 | LGPL-3.0 (npm metadata) | `licenses/lamejs-LICENSE.txt`, `licenses/LGPL-3.0.txt`, `licenses/LAME-LICENSE.txt`, `licenses/LAME-COPYING.txt` |
| `fflate` | 0.8.4 | MIT | `licenses/fflate-MIT.txt` |
| Vite | 8.4.4 | MIT (build tool) | `licenses/Vite-MIT.md` |

The distribution includes the complete upstream lamejs source tree, including its bundled LAME port, notices, lockfile and build configuration, in [lamejs-source.zip](./public/licenses/lamejs-source.zip). It corresponds to npm git commit `1fb0ef5fa177413107e2e107d054a9b994e3f79c`. The original source is also available from the [upstream repository at that commit](https://github.com/shijinyu/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c).

The 2026 First Success G.K. changes are reproducible via `scripts/prepare-lame.js` in the application source in this repository. The script applies the fixed-sample-rate and quality settings to the pinned ESM package before Vite copies it as a separate module. To build the modified module directly from upstream source, set `gfp.out_samplerate = samplerate` after `gfp.in_samplerate = samplerate` and change `gfp.quality` from 3 to 5 in `src/js/index.js`, then install the upstream build dependencies and run `pnpm build`.

To use a modified compatible encoder with the distributed site, replace `assets/lamejs-*.js` at its existing path with the rebuilt ESM module exporting `Mp3Encoder`. The worker loads the module dynamically without a checksum. For a complete site rebuild, unpack the application source, run `npm ci` and `npm run build`. The GPL license text and copyright notice accompany the distribution.
## MP3 streaming decoder

- mpg123-decoder 1.0.3 and @wasm-audio-decoders/common 9.0.7 are MIT. Copyright 2021–2025 Ethan Halsall. See mpg123-wrapper-MIT.txt and mpg123-wrapper-source.zip in this directory. The archive contains the applicable upstream source and Emscripten build settings from commit 8f2428c1cd96b54dab74836c8471ff75fe35cbee.
- The embedded libmpg123 is LGPL-2.1. See libmpg123-COPYING.txt and libmpg123-source.zip for the upstream license and exact submodule source at commit 08247b317163175e62035893af3ff9e71a5dfefd.
- Bundler dependencies are @eshaz/web-worker 1.2.2 (Apache-2.0) and simple-yenc 1.0.4 (MIT). See mpg123-web-worker-Apache-2.0.txt and mpg123-simple-yenc-MIT.txt. The application lockfile pins the npm sources.

For a decoder rebuild, unpack the wrapper source and put the contents of libmpg123-source.zip in modules/mpg123 within that source tree. Use the supplied Makefile targets mpg123-configure and mpg123-decoder with Emscripten and the pinned npm build dependencies. The app loads a separate assets/mpg123-decoder-*.js ESM module with the MPEGDecoder export and no integrity check. A modified compatible module can replace it at the same path. To rebuild the entire site, install the rebuilt decoder package in the application source and run the usual Vite build.


Upstream test audio files were omitted from the source archives. The upstream repositories retain the complete original archives.

