# Nomen Demos

Each folder is a small project. Run one from its folder:

```bash
cd demos/todo && nomen run
```

The GUI demos are for macOS. As is usual there, an app stays running after its
last window closes: quit it from the Dock. In code, `win.close()` closes a
window and `win.quit()` ends the app.

## Button

The smallest app: one button in the middle of a window, which changes the title
when clicked. Shows an `on_click` handler and centering with spacers.

## Todo

A todo list. Add items with the button, and right-click one to delete it. The
list scrolls while the input row stays at the bottom. Shows how an app built on
`Window.run` sets up controls in `#init`, lays them out in `start` and handles
events in `frame`, and how removing a control frees it.

## Controls

Every control in `System::Controls` in one window: text inputs, choices,
progress and pickers, lists, tables and outlines, menus and toolbars, dialogs,
tabs and split views, and composites such as number and one-time-code inputs.
Use it as a reference for how each one is created and read.

## Async

Fetches five letters in parallel, each after a random delay of up to 10
seconds. They arrive in the order they finish, so every run is different. Shows
a nursery of threads reporting through a `Channel`, with the window staying
responsive by polling `Task.is_done()`.

## Terminal

A terminal running your login shell, using `Process.spawn_pty` and a
`TerminalView`. It sleeps until there's input or output, so it uses no CPU when
idle. Copy and paste with Command-C and Command-V, scroll with the wheel and
clear the scrollback with Command-K. Native backends only.

## Process

A console program that runs other programs: capturing output, passing arguments
without a shell, piping into a child process, setting its folder and
environment, handling a missing program and killing a child. It behaves the same
on all three backends.

## HTTP Server

An HTTP/1.1 server built on `HttpServer`. It serves the files in `public/`,
answers `GET /api/stats` with JSON and logs each request. Each connection is
moved into its own coroutine, and `POST /api/shutdown` stops the server after
requests in flight finish.

```bash
cd demos/http_server && nomen run --in src/main.nm -- 8080 public
```

Both arguments are optional. To serve HTTPS, add a PEM certificate and private
key:

```bash
cd demos/http_server && nomen run --in src/main.nm -- 8443 public cert.pem key.pem
```
