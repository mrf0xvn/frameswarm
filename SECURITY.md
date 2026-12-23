# Security

## Reporting a vulnerability

Please do not open a public issue. Write to foxvn.work@gmail.com with what you found and how to reproduce it.

Fixes go into the latest release.

## What to keep in mind

frameswarm runs a web page on your machine. Treat a page from someone else like a program from someone else.

- **A page can read the folder it is served from.** That is the current folder, or the folder of the page if that is somewhere else, or `--root`. Links in the folder count as part of it, wherever they point. A page can also use the internet, so a page you do not trust could send those files away. Render it from a folder that contains nothing else.
- **Chrome's sandbox stays on.** `--chrome-arg=--no-sandbox` turns it off. Use that for your own pages only.
- **The local server is for this machine only.** It listens on 127.0.0.1, on a new port each time, and refuses requests for other host names. The connection for the frames and your soundtrack are behind a random path. While a render runs, other programs on your machine could read the served folder through the server.
- **Pages from a URL may reach your local network.** Chrome normally asks before it lets a public page do that. frameswarm turns that prompt off, because the browser has no window and nobody would see it.
- **The content security policy of a page is turned off,** because it could forbid the connection for the frames.
- **A page from an `http://` address counts as secure.** Otherwise Chrome would not let it use the video encoder. This applies to the address you pass, and only in the browsers of frameswarm.
- **Browser profiles are separate from yours.** Pages do not see your cookies, passwords or extensions.
