import {VideoPool} from "./pool.mjs";

const ID = "burn-video-tokens";

const pool = new VideoPool();

/** Tiles inside Tile#_draw: they copy videos through the same method and must not get a shared one. */
const drawingTiles = new Set();

/* -------------------------------------------- */

Hooks.once("init", () => {
  registerSettings();
  readSettings();
  patch();
  game.modules.get(ID).api = {stats: () => pool.stats()};
});

Hooks.once("canvasReady", () => {
  canvas.app.ticker.add(pool.tick, pool);
  // The ticker stands still in a hidden tab
  setInterval(() => pool.tick(), 1000);
});

Hooks.on("canvasReady", () => pool.update({flush: true}));
Hooks.on("canvasPan", markDirty);
Hooks.on("refreshToken", markDirty);
Hooks.on("drawToken", markDirty);
Hooks.on("destroyToken", markDirty);

function markDirty() {
  pool.dirty = true;
}

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

function registerSettings() {
  const register = (key, data) => game.settings.register(ID, key, {
    name: `BVT.Settings.${key}.name`,
    hint: `BVT.Settings.${key}.hint`,
    scope: "client",
    config: true,
    onChange: applySettings,
    ...data
  });
  register("pause", {type: Boolean, default: true});
  register("share", {type: Boolean, default: true});
  register("phases", {
    type: new foundry.data.fields.NumberField({required: true, nullable: false, integer: true, min: 1, max: 3, step: 1, initial: 3})
  });
}

function readSettings() {
  for ( const key of ["pause", "share", "phases"] ) pool.options[key] = game.settings.get(ID, key);
}

/** Tokens receive their video while drawing, so a change needs a redraw. */
const applySettings = foundry.utils.debounce(() => {
  readSettings();
  if ( !canvas.ready ) return;
  for ( const token of canvas.tokens.placeables ) {
    if ( token.isVideo ) token.renderFlags.set({redraw: true});
  }
}, 100);

/* -------------------------------------------- */
/*  Core methods                                */
/* -------------------------------------------- */

function patch() {
  // The renderer asks a texture for its base texture, and a token's one points further, to the video that is drawn
  const {castToBaseTexture} = PIXI.Texture.prototype;
  PIXI.Texture.prototype.castToBaseTexture = function() {
    return castToBaseTexture.call(this)?.castToBaseTexture();
  };

  wrap("foundry.canvas.placeables.Token.prototype._draw", "WRAPPER", async function(wrapped, ...args) {
    pool.drawing.add(this);
    try {
      return await wrapped(...args);
    } finally {
      pool.drawing.delete(this);
      afterDraw(this);
    }
  });

  // A token removed while it was drawing goes on to the end, when a new token with the same id may already have an image
  // under that name. Core would hand it over to the removed one. Give that one an image of its own: see afterDraw.
  wrap("foundry.canvas.groups.PrimaryCanvasGroup.prototype.addToken", "MIXED", function(wrapped, token, ...args) {
    if ( pool.enabled && token.destroyed ) return token._createMesh();
    return wrapped(token, ...args);
  });

  wrap("foundry.canvas.placeables.Tile.prototype._draw", "WRAPPER", async function(wrapped, ...args) {
    drawingTiles.add(this);
    try {
      return await wrapped(...args);
    } finally {
      drawingTiles.delete(this);
    }
  });

  wrap("foundry.helpers.media.VideoHelper.prototype.cloneTexture", "MIXED", async function(wrapped, source) {
    const token = pool.enabled ? findDrawingToken(source) : null;
    if ( !token ) return wrapped(source);
    const options = {
      file: token.document.texture.src,
      sync: token.document.getFlag("core", "randomizeVideo") === false
    };
    return pool.acquire(source, options, () => wrapped(source));
  });

  wrap("foundry.helpers.media.VideoHelper.prototype.play", "MIXED", async function(wrapped, video, options) {
    return pool.find(video) ? pool.play(video, options) : wrapped(video, options);
  });
}

/**
 * VideoHelper#cloneTexture is not told for whom it copies: find a token that waits for this file. If the call comes
 * from someone else, nothing is spoiled: who really uses the texture is seen later, by afterDraw and by control calls.
 * @param {HTMLVideoElement} source
 * @returns {Token|null}
 */
function findDrawingToken(source) {
  const waitsFor = object => foundry.canvas.getTexture(object.document.texture.src)?.baseTexture?.resource?.source === source;
  for ( const tile of drawingTiles ) if ( waitsFor(tile) ) return null;
  for ( const token of pool.drawing ) {
    if ( !token.isPreview && waitsFor(token) ) return token;
  }
  return null;
}

/** @param {Token} token */
function afterDraw(token) {
  if ( token.destroyed ) {
    // Only its own image: the one on the scene belongs to a living token
    const mesh = token.mesh;
    if ( mesh && !mesh.destroyed && (canvas.primary.tokens.get(token.objectId) !== mesh) ) mesh.destroy({children: true});
    pool.release(token.texture);
    return;
  }
  pool.claim(token);

  // Copied by core itself, for example next to a tile with the same file
  const base = token.texture?.baseTexture;
  if ( !pool.enabled || token.isPreview || !base?.resource || !token.isVideo ) return;
  const cached = foundry.canvas.getTexture(token.document.texture.src)?.baseTexture;
  if ( base !== cached ) pool.adopt(token);
}

/**
 * @param {string} target
 * @param {"WRAPPER"|"MIXED"} type
 * @param {Function} fn     Receives the original method, bound, as the first argument
 */
function wrap(target, type, fn) {
  if ( game.modules.get("lib-wrapper")?.active ) return libWrapper.register(ID, target, fn, type);
  const path = target.split(".");
  const name = path.pop();
  const object = path.reduce((o, key) => o[key], globalThis);
  const original = object[name];
  object[name] = function(...args) {
    return fn.call(this, original.bind(this), ...args);
  };
}
