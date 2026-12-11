---
nomen-lang: minor
nomen: minor
---

!Feat: Tcp.accept and HttpServer.accept fail with Cancelled; read_request gains .cancelled
BREAKING: handle accept()'s result (`server.accept() !! break`) and add `.cancelled` to exhaustive HttpRequestError matches
