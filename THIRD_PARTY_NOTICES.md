# Third-party notices — EM-Chess backend

The backend (`LICENSE`: all rights reserved, Copyright (c) 2026 Emmanouil Kyriakis) is built from the npm packages listed below and
from nothing else third-party: no engine, no images, no fonts, no sounds, no opening or puzzle data. It bundles no GPL code
(command #71 audit; `scripts/check-licenses.mjs` keeps it so in CI: permissive licences only).

Notes:
- `src/game/fourPlayer/*` and `src/game/bughouse/*` are generated from the app's own source (same author); they are not third-party code.
- Rule files mention chessops / scalachess only as the references the rules were checked against; no code of theirs is included.
- Every package below ships its own licence text (and, for MIT / BSD / ISC / Apache-2.0, its copyright notice) inside its folder in
  `node_modules`; those texts are the required notices. Apache-2.0 packages with a `NOTICE` file carry it there too.
- Versions are those of `package-lock.json`; after a dependency change run `npm run notices` (`npm run test:licenses` fails until you do).

## npm packages

<!-- BEGIN GENERATED npm list (npm run notices) -->
| Package | Version | Licence | Used | Source |
| --- | --- | --- | --- | --- |
| @esbuild/aix-ppc64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/aix-ppc64 |
| @esbuild/android-arm | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/android-arm |
| @esbuild/android-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/android-arm64 |
| @esbuild/android-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/android-x64 |
| @esbuild/darwin-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/darwin-arm64 |
| @esbuild/darwin-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/darwin-x64 |
| @esbuild/freebsd-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/freebsd-arm64 |
| @esbuild/freebsd-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/freebsd-x64 |
| @esbuild/linux-arm | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-arm |
| @esbuild/linux-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-arm64 |
| @esbuild/linux-ia32 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-ia32 |
| @esbuild/linux-loong64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-loong64 |
| @esbuild/linux-mips64el | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-mips64el |
| @esbuild/linux-ppc64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-ppc64 |
| @esbuild/linux-riscv64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-riscv64 |
| @esbuild/linux-s390x | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-s390x |
| @esbuild/linux-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/linux-x64 |
| @esbuild/netbsd-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/netbsd-arm64 |
| @esbuild/netbsd-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/netbsd-x64 |
| @esbuild/openbsd-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/openbsd-arm64 |
| @esbuild/openbsd-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/openbsd-x64 |
| @esbuild/openharmony-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/openharmony-arm64 |
| @esbuild/sunos-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/sunos-x64 |
| @esbuild/win32-arm64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/win32-arm64 |
| @esbuild/win32-ia32 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/win32-ia32 |
| @esbuild/win32-x64 | 0.28.2 | MIT | development | https://www.npmjs.com/package/@esbuild/win32-x64 |
| @prisma/client | 6.19.3 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/client |
| @prisma/config | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/config |
| @prisma/debug | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/debug |
| @prisma/engines | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/engines |
| @prisma/engines-version | 6.12.0-15.8047c96bbd92db98a2abc7c9323ce77c02c89dbc | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/engines-version |
| @prisma/fetch-engine | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/fetch-engine |
| @prisma/get-platform | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/@prisma/get-platform |
| @socket.io/component-emitter | 3.1.2 | MIT | production | https://www.npmjs.com/package/@socket.io/component-emitter |
| @types/body-parser | 1.19.6 | MIT | production | https://www.npmjs.com/package/@types/body-parser |
| @types/connect | 3.4.38 | MIT | production | https://www.npmjs.com/package/@types/connect |
| @types/cors | 2.8.19 | MIT | production | https://www.npmjs.com/package/@types/cors |
| @types/express | 5.0.6 | MIT | production | https://www.npmjs.com/package/@types/express |
| @types/express-serve-static-core | 5.1.3 | MIT | production | https://www.npmjs.com/package/@types/express-serve-static-core |
| @types/http-errors | 2.0.5 | MIT | production | https://www.npmjs.com/package/@types/http-errors |
| @types/jsonwebtoken | 9.0.10 | MIT | production | https://www.npmjs.com/package/@types/jsonwebtoken |
| @types/ms | 2.1.0 | MIT | production | https://www.npmjs.com/package/@types/ms |
| @types/node | 22.20.4 | MIT | production | https://www.npmjs.com/package/@types/node |
| @types/qs | 6.15.1 | MIT | production | https://www.npmjs.com/package/@types/qs |
| @types/range-parser | 1.2.7 | MIT | production | https://www.npmjs.com/package/@types/range-parser |
| @types/send | 1.2.1 | MIT | production | https://www.npmjs.com/package/@types/send |
| @types/serve-static | 2.2.0 | MIT | production | https://www.npmjs.com/package/@types/serve-static |
| @types/ws | 8.18.1 | MIT | production | https://www.npmjs.com/package/@types/ws |
| accepts | 2.0.0 | MIT | production | https://www.npmjs.com/package/accepts |
| accepts | 1.3.8 | MIT | production | https://www.npmjs.com/package/accepts |
| base64id | 2.0.0 | MIT | production | https://www.npmjs.com/package/base64id |
| bcryptjs | 3.0.3 | BSD-3-Clause | production | https://www.npmjs.com/package/bcryptjs |
| body-parser | 2.4.0 | MIT | production | https://www.npmjs.com/package/body-parser |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | production | https://www.npmjs.com/package/buffer-equal-constant-time |
| bytes | 3.1.2 | MIT | production | https://www.npmjs.com/package/bytes |
| call-bind-apply-helpers | 1.0.2 | MIT | production | https://www.npmjs.com/package/call-bind-apply-helpers |
| call-bound | 1.0.4 | MIT | production | https://www.npmjs.com/package/call-bound |
| chess.js | 1.4.0 | BSD-2-Clause | production | https://www.npmjs.com/package/chess.js |
| content-disposition | 2.0.1 | MIT | production | https://www.npmjs.com/package/content-disposition |
| content-type | 2.1.0 | MIT | production | https://www.npmjs.com/package/content-type |
| cookie | 0.7.2 | MIT | production | https://www.npmjs.com/package/cookie |
| cookie-signature | 1.2.2 | MIT | production | https://www.npmjs.com/package/cookie-signature |
| cors | 2.8.6 | MIT | production | https://www.npmjs.com/package/cors |
| debug | 4.4.3 | MIT | production | https://www.npmjs.com/package/debug |
| depd | 2.0.0 | MIT | production | https://www.npmjs.com/package/depd |
| dotenv | 16.6.1 | BSD-2-Clause | production | https://www.npmjs.com/package/dotenv |
| dunder-proto | 1.0.1 | MIT | production | https://www.npmjs.com/package/dunder-proto |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | production | https://www.npmjs.com/package/ecdsa-sig-formatter |
| ee-first | 1.1.1 | MIT | production | https://www.npmjs.com/package/ee-first |
| encodeurl | 2.0.0 | MIT | production | https://www.npmjs.com/package/encodeurl |
| engine.io | 6.6.10 | MIT | production | https://www.npmjs.com/package/engine.io |
| engine.io-client | 6.6.6 | MIT | development | https://www.npmjs.com/package/engine.io-client |
| engine.io-parser | 5.2.3 | MIT | production | https://www.npmjs.com/package/engine.io-parser |
| es-define-property | 1.0.1 | MIT | production | https://www.npmjs.com/package/es-define-property |
| es-errors | 1.3.0 | MIT | production | https://www.npmjs.com/package/es-errors |
| es-object-atoms | 1.1.2 | MIT | production | https://www.npmjs.com/package/es-object-atoms |
| esbuild | 0.28.2 | MIT | development | https://www.npmjs.com/package/esbuild |
| escape-html | 1.0.3 | MIT | production | https://www.npmjs.com/package/escape-html |
| etag | 1.8.1 | MIT | production | https://www.npmjs.com/package/etag |
| express | 5.3.0 | MIT | production | https://www.npmjs.com/package/express |
| express-rate-limit | 8.7.2 | MIT | production | https://www.npmjs.com/package/express-rate-limit |
| finalhandler | 2.1.1 | MIT | production | https://www.npmjs.com/package/finalhandler |
| forwarded | 0.2.0 | MIT | production | https://www.npmjs.com/package/forwarded |
| fresh | 2.0.0 | MIT | production | https://www.npmjs.com/package/fresh |
| fsevents | 2.3.3 | MIT | development | https://www.npmjs.com/package/fsevents |
| function-bind | 1.1.2 | MIT | production | https://www.npmjs.com/package/function-bind |
| get-intrinsic | 1.3.0 | MIT | production | https://www.npmjs.com/package/get-intrinsic |
| get-proto | 1.0.1 | MIT | production | https://www.npmjs.com/package/get-proto |
| gopd | 1.2.0 | MIT | production | https://www.npmjs.com/package/gopd |
| has-symbols | 1.1.0 | MIT | production | https://www.npmjs.com/package/has-symbols |
| hasown | 2.0.4 | MIT | production | https://www.npmjs.com/package/hasown |
| helmet | 8.3.0 | MIT | production | https://www.npmjs.com/package/helmet |
| http-errors | 2.0.1 | MIT | production | https://www.npmjs.com/package/http-errors |
| iconv-lite | 0.7.3 | MIT | production | https://www.npmjs.com/package/iconv-lite |
| inherits | 2.0.4 | ISC | production | https://www.npmjs.com/package/inherits |
| ip-address | 10.7.5 | MIT | production | https://www.npmjs.com/package/ip-address |
| ipaddr.js | 1.9.1 | MIT | production | https://www.npmjs.com/package/ipaddr.js |
| is-promise | 4.0.0 | MIT | production | https://www.npmjs.com/package/is-promise |
| jiti | 2.4.2 | MIT | production | https://www.npmjs.com/package/jiti |
| jsonwebtoken | 9.0.3 | MIT | production | https://www.npmjs.com/package/jsonwebtoken |
| jwa | 2.0.1 | MIT | production | https://www.npmjs.com/package/jwa |
| jws | 4.0.1 | MIT | production | https://www.npmjs.com/package/jws |
| lodash.includes | 4.3.0 | MIT | production | https://www.npmjs.com/package/lodash.includes |
| lodash.isboolean | 3.0.3 | MIT | production | https://www.npmjs.com/package/lodash.isboolean |
| lodash.isinteger | 4.0.4 | MIT | production | https://www.npmjs.com/package/lodash.isinteger |
| lodash.isnumber | 3.0.3 | MIT | production | https://www.npmjs.com/package/lodash.isnumber |
| lodash.isplainobject | 4.0.6 | MIT | production | https://www.npmjs.com/package/lodash.isplainobject |
| lodash.isstring | 4.0.1 | MIT | production | https://www.npmjs.com/package/lodash.isstring |
| lodash.once | 4.1.1 | MIT | production | https://www.npmjs.com/package/lodash.once |
| math-intrinsics | 1.1.0 | MIT | production | https://www.npmjs.com/package/math-intrinsics |
| media-typer | 1.1.1 | MIT | production | https://www.npmjs.com/package/media-typer |
| merge-descriptors | 2.0.0 | MIT | production | https://www.npmjs.com/package/merge-descriptors |
| mime-db | 1.52.0 | MIT | production | https://www.npmjs.com/package/mime-db |
| mime-db | 1.54.0 | MIT | production | https://www.npmjs.com/package/mime-db |
| mime-types | 2.1.35 | MIT | production | https://www.npmjs.com/package/mime-types |
| mime-types | 3.0.2 | MIT | production | https://www.npmjs.com/package/mime-types |
| ms | 2.1.3 | MIT | production | https://www.npmjs.com/package/ms |
| negotiator | 0.6.3 | MIT | production | https://www.npmjs.com/package/negotiator |
| negotiator | 1.1.0 | MIT | production | https://www.npmjs.com/package/negotiator |
| object-assign | 4.1.1 | MIT | production | https://www.npmjs.com/package/object-assign |
| object-inspect | 1.13.4 | MIT | production | https://www.npmjs.com/package/object-inspect |
| on-finished | 2.4.1 | MIT | production | https://www.npmjs.com/package/on-finished |
| once | 1.4.0 | ISC | production | https://www.npmjs.com/package/once |
| parseurl | 1.3.3 | MIT | production | https://www.npmjs.com/package/parseurl |
| path-to-regexp | 8.4.2 | MIT | production | https://www.npmjs.com/package/path-to-regexp |
| playwright-core | 1.64.1 | Apache-2.0 | development | https://www.npmjs.com/package/playwright-core |
| prisma | 6.12.0 | Apache-2.0 | production | https://www.npmjs.com/package/prisma |
| proxy-addr | 2.0.8 | MIT | production | https://www.npmjs.com/package/proxy-addr |
| qs | 6.17.1 | BSD-3-Clause | production | https://www.npmjs.com/package/qs |
| range-parser | 1.3.0 | MIT | production | https://www.npmjs.com/package/range-parser |
| raw-body | 3.0.2 | MIT | production | https://www.npmjs.com/package/raw-body |
| router | 2.2.0 | MIT | production | https://www.npmjs.com/package/router |
| safe-buffer | 5.2.1 | MIT | production | https://www.npmjs.com/package/safe-buffer |
| safer-buffer | 2.1.2 | MIT | production | https://www.npmjs.com/package/safer-buffer |
| semver | 7.8.5 | ISC | production | https://www.npmjs.com/package/semver |
| send | 1.2.1 | MIT | production | https://www.npmjs.com/package/send |
| serve-static | 2.2.1 | MIT | production | https://www.npmjs.com/package/serve-static |
| setprototypeof | 1.2.0 | ISC | production | https://www.npmjs.com/package/setprototypeof |
| side-channel | 1.1.1 | MIT | production | https://www.npmjs.com/package/side-channel |
| side-channel-list | 1.0.1 | MIT | production | https://www.npmjs.com/package/side-channel-list |
| side-channel-map | 1.0.1 | MIT | production | https://www.npmjs.com/package/side-channel-map |
| side-channel-weakmap | 1.0.2 | MIT | production | https://www.npmjs.com/package/side-channel-weakmap |
| socket.io | 4.8.3 | MIT | production | https://www.npmjs.com/package/socket.io |
| socket.io-adapter | 2.5.8 | MIT | production | https://www.npmjs.com/package/socket.io-adapter |
| socket.io-client | 4.8.3 | MIT | development | https://www.npmjs.com/package/socket.io-client |
| socket.io-parser | 4.2.7 | MIT | production | https://www.npmjs.com/package/socket.io-parser |
| statuses | 2.0.2 | MIT | production | https://www.npmjs.com/package/statuses |
| toidentifier | 1.0.1 | MIT | production | https://www.npmjs.com/package/toidentifier |
| tsx | 4.23.14 | MIT | development | https://www.npmjs.com/package/tsx |
| type-is | 2.1.0 | MIT | production | https://www.npmjs.com/package/type-is |
| typescript | 5.9.3 | Apache-2.0 | production | https://www.npmjs.com/package/typescript |
| undici-types | 6.21.0 | MIT | production | https://www.npmjs.com/package/undici-types |
| unpipe | 1.0.0 | MIT | production | https://www.npmjs.com/package/unpipe |
| vary | 1.1.2 | MIT | production | https://www.npmjs.com/package/vary |
| wrappy | 1.0.2 | ISC | production | https://www.npmjs.com/package/wrappy |
| ws | 8.21.3 | MIT | production | https://www.npmjs.com/package/ws |
| xmlhttprequest-ssl | 2.1.2 | MIT (reviewed) | development | https://www.npmjs.com/package/xmlhttprequest-ssl |
| yaml | 2.9.1 | ISC | development | https://www.npmjs.com/package/yaml |
<!-- END GENERATED npm list -->
