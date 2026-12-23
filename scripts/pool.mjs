import {createStandIn, dismiss} from "./stand-in.mjs";

/**
 * The videos behind animated tokens.
 *
 * Core gives every token its own copy of the video and never pauses it. Here a copy is created
 * once per file (or once per phase, see MIN_PER_PHASE), shown by every token with that file,
 * and plays only while at least one of those tokens can be seen by this client.
 *
 * To the rest of the code each token still has a texture and a video element of its own (see TokenBase): as soon as
 * someone controls the video of one token, that token gets a copy for itself.
 *
 * Who still needs a video is not counted by hand: each update looks at the tokens that received one and
 * drops what none of them holds. A token removed half way through drawing therefore cannot leak.
 */

/** A new phase is opened only when every phase then has at least this many tokens. */
const MIN_PER_PHASE = 3;

/** Extra area around the screen where videos keep playing, as a share of the screen size. */
const SCREEN_MARGIN = 0.25;

/** How long a video plays on after its last token went out of sight, ms. */
const PAUSE_DELAY = 500;

/** How long a video without tokens is kept: a redrawn token picks it up again, ms. */
const LINGER = 2000;

const {play, pause} = HTMLMediaElement.prototype;

/* -------------------------------------------- */

/** One playing copy of a video file. */
class TokenVideo {
  /**
   * @param {HTMLVideoElement} source   The cached video this one was copied from: tokens with the same file have the same
   * @param {object} options
   * @param {string} options.file       The path of the file, for stats only
   * @param {string} options.kind       Which tokens may share it: "free", "sync" (random start turned off) or "solo"
   * @param {number} [options.phase]    Index of the phase within its group
   */
  constructor(source, {file, kind, phase = 0}) {
    this.source = source;
    this.file = file;
    this.kind = kind;
    this.phase = phase;
  }

  /** The texture that is drawn. Absent while the copy is loading. @type {PIXI.BaseTexture} */
  base;

  /** @type {HTMLVideoElement} */
  video;

  /** Resolves when the copy can be drawn. @type {Promise<void>} */
  loading;

  /** Core's own copying, given by the first token that needed this video. @type {() => Promise<PIXI.Texture>} */
  createCopy;

  /** The tokens' textures that belong to this video. @type {Set<TokenBase>} */
  leases = new Set();

  /** Tokens that wait for the copy to load. */
  waiting = 0;

  /** The token whose copy was made by core itself: see VideoPool#adopt. @type {Token} */
  adoptedFrom;

  /** Paused by other code: not ours to resume. */
  held = false;

  lastSeen = performance.now();
  emptySince = null;

  /* -------------------------------------------- */

  get holders() {
    return this.leases.size + this.waiting;
  }

  /** Learn when other code pauses or plays the video, even while it already rests. */
  attach(video) {
    this.video = video;
    video.pause = () => {
      this.held = true;
      pause.call(video);
    };
    video.play = () => {
      this.held = false;
      return play.call(video);
    };
  }

  run() {
    // A video that does not loop stays at its end. In a hidden tab the browser pauses videos by itself: leave them alone.
    if ( !this.video.paused || this.video.ended || this.held || game.video.locked || document.hidden ) return;
    play.call(this.video).catch(() => {}); // Refused by the browser: the next update tries again
  }

  rest() {
    if ( !this.video.paused ) pause.call(this.video);
  }

  destroy() {
    if ( this.base ) this.base.destroy();
    else this.resource?.destroy();
  }
}

/* -------------------------------------------- */

/** Never uploaded and never frees the video: that is up to the texture behind it. */
class TokenResource extends PIXI.VideoResource {
  constructor(element) {
    super(element, {autoLoad: false, autoPlay: false});
    this.internal = true;
  }

  upload() {
    return false;
  }

  dispose() {
    this.source = null;
  }
}

/**
 * The base texture a token gets. It has the token's own video element; the renderer draws the texture of a TokenVideo
 * instead (castToBaseTexture), so tokens with one video are still one texture on the graphics card.
 */
class TokenBase extends PIXI.BaseTexture {
  /**
   * @param {VideoPool} pool
   * @param {TokenVideo} entry
   */
  constructor(pool, entry) {
    const role = {video: entry.video};
    super(new TokenResource(entry.kind === "solo" ? entry.video : createStandIn(role)), {alphaMode: entry.base.alphaMode});
    role.wake = () => pool.separate(this);
    this.#pool = pool;
    this.#role = role;
    this.entry = entry;
    this.picture = entry;
    entry.leases.add(this);
  }

  #pool;
  #role;

  /** The video this token belongs to. @type {TokenVideo} */
  entry;

  /** The video that is drawn: another one while its own is loading. @type {TokenVideo} */
  picture;

  /**
   * Tokens that use this texture (one, and the previews dragged from it), each through a PIXI.Texture of its own.
   * @type {Map<Token, PIXI.Texture>}
   */
  owners = new Map();

  /** The owner is known, or it is known that there will be none. */
  claimed = false;

  /** VideoHelper#play was not called yet. */
  fresh = true;

  get element() {
    return this.resource.source;
  }

  castToBaseTexture() {
    return this.picture.base;
  }

  /** @param {TokenVideo} entry   Loaded */
  show(entry) {
    this.picture = entry;
    this.#role.video = entry.video;
  }

  own(token) {
    if ( this.owners.get(token) === token.texture ) return;
    this.#disown(token);
    this.owners.set(token, token.texture);
  }

  /** Core never destroys the texture of a preview, so it would stay subscribed to this one. */
  #disown(token) {
    const texture = this.owners.get(token);
    if ( texture ) this.off("update", texture.onBaseTextureUpdated, texture);
    this.owners.delete(token);
  }

  forgetFormerOwners() {
    for ( const token of this.owners.keys() ) {
      const inUse = (token.texture?.baseTexture === this) || (token.mesh?.texture?.baseTexture === this);
      // Removed while the canvas was redrawn: core drops the token without destroying it, only its image is destroyed.
      // The document cannot tell alone: its _destroyed stays set for living tokens after every redraw of the canvas.
      const dropped = token.mesh?.destroyed && (token.document._object !== token);
      if ( token.destroyed || dropped || !inUse ) this.#disown(token);
    }
  }

  /** Core destroys the texture of every token it redraws or removes. A preview may still use it: update() decides. */
  destroy() {
    this.claimed = true;
    this.#pool.dirty = true;
  }

  free() {
    dismiss(this.element);
    super.destroy();
  }
}

/* -------------------------------------------- */

export class VideoPool {
  /** Includes the videos that are still loading. @type {Set<TokenVideo>} */
  #videos = new Set();

  /** @type {WeakMap<HTMLVideoElement, TokenBase>} */
  #byElement = new WeakMap();

  /** Tokens inside Token#_draw. @type {Set<Token>} */
  drawing = new Set();

  /** Something changed that may start or stop a video. */
  dirty = false;

  #lastUpdate = 0;

  /** Set from the module settings. */
  options = {pause: true, share: true, phases: 3};

  get enabled() {
    return this.options.pause || this.options.share;
  }

  /* -------------------------------------------- */
  /*  Handing out                                 */
  /* -------------------------------------------- */

  /**
   * A texture for one token.
   * @param {HTMLVideoElement} source                     The cached video of the token's file
   * @param {object} options
   * @param {string} options.file                         The path of the file
   * @param {boolean} options.sync                        The token's random start is turned off
   * @param {() => Promise<PIXI.Texture>} createCopy      Core's own copying
   * @returns {Promise<PIXI.Texture>}
   */
  async acquire(source, {file, sync}, createCopy) {
    if ( this.dirty ) this.update(); // Tokens that are being redrawn have let go of their videos
    const entry = this.#pick(source, file, sync);
    entry.createCopy ??= createCopy;
    entry.waiting++;
    try {
      await this.#load(entry);
      const base = new TokenBase(this, entry);
      this.#byElement.set(base.element, base);
      return new PIXI.Texture(base);
    } finally {
      entry.waiting--;
    }
  }

  /** The least used video of the group, or a new one. */
  #pick(source, file, sync) {
    if ( !this.options.share ) return this.#add(new TokenVideo(source, {file, kind: "solo"}));
    const kind = sync ? "sync" : "free";
    const group = [...this.#videos].filter(v => (v.source === source) && (v.kind === kind));
    const tokens = group.reduce((n, v) => n + v.holders, 1);
    const phases = sync || !Number.isFinite(source.duration) ? 1
      : Math.clamp(Math.floor(tokens / MIN_PER_PHASE), 1, this.options.phases);
    let best;
    for ( let phase = 0; phase < phases; phase++ ) {
      const video = group.find(v => v.phase === phase);
      if ( !video ) return this.#add(new TokenVideo(source, {file, kind, phase}));
      if ( !best || (video.holders < best.holders) ) best = video;
    }
    return best;
  }

  #add(entry) {
    this.#videos.add(entry);
    return entry;
  }

  /** @returns {Promise<void>} */
  #load(entry) {
    return entry.loading ??= (async () => {
      try {
        const texture = await entry.createCopy();
        entry.base = texture.baseTexture;
        texture.destroy();
        entry.attach(entry.base.resource.source);
        entry.video.loop = true;
        const start = this.#startTime(entry);
        if ( start ) entry.video.currentTime = start;
      } catch(err) {
        this.#videos.delete(entry);
        throw err;
      }
    })();
  }

  /** Where a new copy starts: as random as core for the first phase, the others spread evenly from it. */
  #startTime(entry) {
    const duration = entry.video.duration;
    if ( (entry.kind === "sync") || !Number.isFinite(duration) ) return 0;
    const first = [...this.#videos].find(v => (v !== entry) && v.video && (v.source === entry.source) && (v.kind === "free"));
    if ( !first || (entry.kind === "solo") ) return Math.random() * duration;
    return (first.video.currentTime + ((entry.phase - first.phase) * duration / this.options.phases) + duration) % duration;
  }

  /** Give a token's texture another video. It shows the former one until the new one is loaded. */
  async #move(base, entry) {
    base.entry.leases.delete(base);
    entry.leases.add(base);
    base.entry = entry;
    try {
      await entry.loading;
    } catch(err) {
      if ( !base.destroyed && (base.entry === entry) ) {
        entry.leases.delete(base);
        base.picture.leases.add(base);
        base.entry = base.picture;
      }
      throw err;
    }
    if ( base.destroyed || (base.entry !== entry) ) return;
    base.show(entry);
    this.dirty = true;
  }

  /**
   * Other code controls the video of one token: its element becomes a copy of the shared video, at the same moment.
   * @param {TokenBase} base
   */
  separate(base) {
    const {element, picture} = base;
    const shared = picture.video;
    const own = this.#add(new TokenVideo(picture.source, {file: picture.file, kind: "solo"}));
    own.attach(element);

    for ( const {name, value} of shared.attributes ) if ( name !== "src" ) element.setAttribute(name, value);
    element.src = shared.currentSrc;
    own.resource = new PIXI.VideoResource(element, {autoLoad: false, autoPlay: false});
    own.resource.internal = true;
    own.resource.load().catch(() => {}); // Never settles if the video is sought first: wait for a picture instead
    for ( const name of ["loop", "muted", "volume", "playbackRate", "currentTime"] ) element[name] = shared[name];
    if ( !shared.paused ) own.run();

    // The element does not know these until the file is open, but the caller may need them right now
    const known = ["duration", "videoWidth", "videoHeight"];
    for ( const name of known ) Object.defineProperty(element, name, {configurable: true, value: shared[name]});
    element.addEventListener("loadedmetadata", () => {
      for ( const name of known ) delete element[name];
    }, {once: true});

    own.loading = new Promise((resolve, reject) => {
      element.addEventListener("error", () => reject(element.error), {once: true});
      onPicture(element, () => {
        if ( own.resource.destroyed ) return;
        own.resource.update();
        own.base ??= new PIXI.BaseTexture(own.resource, {alphaMode: picture.base.alphaMode});
        resolve();
      });
    });
    this.#move(base, own).catch(err => console.warn("burn-video-tokens | No separate video for a token:", err));
    this.dirty = true;
  }

  /* -------------------------------------------- */
  /*  Owners                                      */
  /* -------------------------------------------- */

  /** The token has received its texture. */
  claim(token) {
    const base = token.texture?.baseTexture;
    if ( !(base instanceof TokenBase) || token.destroyed ) return;
    base.own(token);
    base.claimed = true;
  }

  /** The token of this texture is gone: do not wait for it to claim the texture. */
  release(texture) {
    const base = texture?.baseTexture;
    if ( base instanceof TokenBase ) base.claimed = true;
    this.dirty = true;
  }

  /**
   * Watch a copy that core made itself, so that it can be paused too.
   * @param {Token} token
   */
  adopt(token) {
    const base = token.texture.baseTexture;
    const video = base.resource.source;
    if ( (base instanceof TokenBase) || this.find(video) ) return;
    const entry = this.#add(new TokenVideo(video, {file: token.document.texture.src, kind: "solo"}));
    entry.base = base;
    entry.adoptedFrom = token;
    entry.attach(video);
    base.once("destroyed", () => this.#videos.delete(entry));
  }

  /* -------------------------------------------- */
  /*  Playback                                    */
  /* -------------------------------------------- */

  /**
   * The video that belongs to the token with this element.
   * @param {HTMLVideoElement} element
   * @returns {TokenVideo|undefined}
   */
  find(element) {
    const base = this.#byElement.get(element);
    if ( base ) return base.entry;
    for ( const entry of this.#videos ) if ( entry.video === element ) return entry;
  }

  /**
   * VideoHelper#play for an element of ours.
   * @param {HTMLVideoElement} element
   * @param {object} options
   */
  play(element, {playing = true, loop = true, offset, volume} = {}) {
    if ( volume !== undefined ) element.volume = volume;

    // The first call comes from Token#_draw. The start is already chosen; only a random offset tells who wanted one.
    const base = this.#byElement.get(element);
    if ( base?.fresh ) {
      base.fresh = false;
      if ( playing && loop ) return this.#settle(base, offset === undefined);
    }

    element.loop = loop;
    if ( !playing ) return element.pause();
    if ( Number.isFinite(offset) ) element.currentTime = Math.clamp(offset, 0, element.duration);
    this.find(element).held = false;
    this.dirty = true;
  }

  /** The texture was picked for a token waiting for this file, maybe not the one that took it: check the start. */
  #settle(base, sync) {
    this.dirty = true;
    const {source, file, kind} = base.entry;
    if ( (kind === "solo") || !Number.isFinite(source.duration) || (sync === (kind === "sync")) ) return;
    const entry = this.#pick(source, file, sync);
    // Core's copying is out of reach here: libWrapper lets it be called only before cloneTexture returns
    entry.createCopy ??= () => copyVideo(source, base.picture.base.alphaMode);
    this.#load(entry).catch(() => {}); // The token then keeps what it has
    this.#move(base, entry).catch(() => {});
  }

  /* -------------------------------------------- */

  /** Called on every frame and on a slow timer. */
  tick() {
    if ( !this.#videos.size ) return;
    if ( this.dirty || ((performance.now() - this.#lastUpdate) > 250) ) this.update();
  }

  /**
   * Drop what no token holds any more, then play what is seen and pause the rest.
   * @param {object} [options]
   * @param {boolean} [options.flush]   Do not keep videos without tokens for later
   */
  update({flush = false} = {}) {
    const now = this.#lastUpdate = performance.now();
    this.dirty = false;
    const area = this.options.pause ? visibleArea() : null;
    const used = new Set();
    const seen = new Set();

    for ( const token of this.drawing ) this.claim(token);
    for ( const entry of this.#videos ) {
      if ( entry.adoptedFrom ) {
        used.add(entry);
        if ( shows(entry.adoptedFrom, entry.base, area) ) seen.add(entry);
      }
      for ( const base of entry.leases ) {
        base.forgetFormerOwners();
        if ( !base.owners.size && base.claimed ) {
          entry.leases.delete(base);
          this.#byElement.delete(base.element);
          base.free();
          continue;
        }
        used.add(entry).add(base.picture);
        // Not claimed: taken by other code, which will show it who knows where. Plays until destroyed, as in core.
        if ( !base.claimed || [...base.owners.keys()].some(token => shows(token, base, area)) ) seen.add(entry).add(base.picture);
      }
    }

    for ( const entry of this.#videos ) {
      if ( !entry.video ) continue; // Still loading

      if ( !used.has(entry) && !entry.waiting ) {
        entry.emptySince ??= now;
        if ( flush || ((now - entry.emptySince) > LINGER) ) {
          this.#videos.delete(entry);
          entry.destroy();
          continue;
        }
      }
      else entry.emptySince = null;

      if ( seen.has(entry) || (!area && used.has(entry)) ) entry.lastSeen = now;
      if ( entry.lastSeen === now ) entry.run();
      else if ( (now - entry.lastSeen) > PAUSE_DELAY ) entry.rest();
    }
  }

  /* -------------------------------------------- */

  /** For checks from the console. */
  stats() {
    return [...this.#videos].map(v => ({
      file: v.file, kind: v.kind, phase: v.phase, tokens: v.adoptedFrom ? 1 : v.leases.size,
      playing: !!v.video && !v.video.paused, time: v.video?.currentTime ?? null, video: v.video
    }));
  }
}

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

/** What VideoHelper#cloneTexture does. */
async function copyVideo(source, alphaMode) {
  const resource = new PIXI.VideoResource(source.cloneNode(true), {autoPlay: false});
  resource.internal = true;
  await resource.load();
  return new PIXI.Texture(new PIXI.BaseTexture(resource, {alphaMode}));
}

/**
 * Call back whenever a video has a new picture that can be drawn, also when a paused one gets it by seeking.
 * The browser announces the picture and the state of the video separately, in any order: both are needed.
 */
function onPicture(video, callback) {
  let pictured = !video.requestVideoFrameCallback; // Not in every browser: then the state has to do
  const check = () => {
    if ( pictured && (video.readyState > 1) && !video.seeking ) callback();
  };
  for ( const event of ["loadeddata", "canplay", "seeked"] ) video.addEventListener(event, check);
  if ( pictured ) return;
  const next = () => {
    pictured = true;
    check();
    video.requestVideoFrameCallback(next);
  };
  video.requestVideoFrameCallback(next);
}

/** The part of the scene on screen, with a margin. The scene may be rotated or skewed: the box around the corners. */
function visibleArea() {
  const [width, height] = canvas.screenDimensions;
  const mx = width * SCREEN_MARGIN;
  const my = height * SCREEN_MARGIN;
  const {transform} = canvas.stage;
  transform.updateLocalTransform(); // The world transform is behind until the next frame is drawn
  const corners = [[-mx, -my], [width + mx, -my], [-mx, height + my], [width + mx, height + my]]
    .map(([x, y]) => transform.localTransform.applyInverse({x, y}));
  const xs = corners.map(p => p.x);
  const ys = corners.map(p => p.y);
  return {left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys)};
}

/** Does the token show this texture where this client sees it (or is about to, just beyond the edge of the screen)? */
function shows(token, base, area) {
  const mesh = token.mesh;
  if ( token.destroyed || (mesh?.texture?.baseTexture !== base) ) return false;
  if ( !area ) return true;
  if ( !token.visible || !token.renderable || !mesh.visible || !mesh.renderable || !(mesh.alpha > 0) ) return false;
  const b = mesh.canvasBounds;
  return (b.right > area.left) && (b.left < area.right) && (b.bottom > area.top) && (b.top < area.bottom);
}
