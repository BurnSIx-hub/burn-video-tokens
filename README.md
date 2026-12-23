# 🔥 Video Tokens

[Русский](README.ru.md)

A Foundry VTT 14 module that makes animated (video) tokens cheaper for the computer.

Foundry gives every animated token its own copy of the video and keeps all of them playing,
seen or not. This module:

- **pauses the videos of tokens out of sight** — off screen, hidden or in the fog; the video
  goes on when the token is visible again;
- **shows identical tokens from one video** instead of running a copy for each.

Nothing changes in the world's data, and the picture is not re-encoded or scaled down.
To other modules and macros every token still has a texture and a video element of its own:
as soon as something pauses, rewinds or changes the speed of one token's video, that token
gets its own copy and continues from the same frame.

## What it gives

30 animated tokens of 2048 px on the scene, busy CPU threads out of 16, one desktop PC:

| Scene | Foundry alone | With the module |
|---|---|---|
| 30 identical tokens on screen | 13.0 | 1.8 |
| 30 identical tokens off screen | 13.0 | 0.2 |
| 30 tokens from 6 files on screen | 13.8 | 4.1 |
| 30 tokens from 6 files off screen | 13.8 | 0.2 |

The gain depends on how many tokens repeat and how many are out of sight. A scene where every
animated token is different and on screen gains little.

## Settings (per player)

| Setting | What it does |
|---|---|
| Pause unseen tokens | On by default. |
| Shared video | On by default. |
| Variety of identical tokens | 1–3 copies of a video, so that a large group of identical tokens does not move in step. 1 is the lightest. Default 3. |

Tokens with "random start" turned off share one video and move in step, as their settings ask.

## Installation

In Foundry: **Add-on Modules → Install Module**, paste the manifest link:

```
https://github.com/BurnSIx-hub/burn-video-tokens/releases/latest/download/module.json
```

[libWrapper](https://foundryvtt.com/packages/lib-wrapper) is recommended, the module also works without it.

## Known limitations

- A video file with a single keyframe can stutter for about 0.4 s when it has to jump to
  another moment. Re-encode such a file with regular keyframes.
- For other modules, `token.sourceElement` is not the picture itself until something has
  controlled that token's video: `drawImage`, `createImageBitmap` and WebGL uploads get nothing
  from it. `PIXI.Texture.from` works.
- `ontimeupdate`, `onseeked` and similar properties of that element do not fire; events added
  with `addEventListener` do.
- A module that changes the texture of a single token (for example its scale mode) has no effect,
  and that texture does not send `update` events.
- With **Shared video** on, changing the volume or speed of one token's video changes it for
  every token that shares it.
- A copy of a token's texture drawn elsewhere (a portrait, a HUD) freezes while the token itself
  is off screen. Turn **Pause unseen tokens** off if you need it to move.
- Not checked: Safari, a weak computer, a world with many modules, a session of several hours,
  the Foundry desktop application.

## License

[MIT](LICENSE)
