/**
 * A <video> element of its own for every token that shows a shared video.
 *
 * Other code reaches a token's video through token.sourceElement, token.mesh.sourceElement or the texture, and takes it
 * for this token's alone, as in core. While the element stands in, it has no file and costs nothing: whatever is read
 * from it comes from the shared video. The first attempt to control it (pause, seek, speed, loop...) wakes it up,
 * and from then on it is an ordinary video of one token.
 */

/** Methods that change nothing. A shared video plays by itself, so play() has nothing to change either. */
const READING = ["canPlayType", "cloneNode", "getAttribute", "hasAttribute", "getVideoPlaybackQuality",
  "requestVideoFrameCallback", "cancelVideoFrameCallback"];

/** Core sets the volume of all videos at once (the environment volume slider): no reason to part. */
const COMMON = ["volume", "muted"];

/**
 * @typedef {object} StandInRole
 * @property {HTMLVideoElement} video     The shared video the element speaks for
 * @property {() => void} [wake]          Give the element a file of its own. Called when it is an ordinary element again
 */

/** @type {WeakMap<HTMLVideoElement, StandInRole>} */
const roles = new WeakMap();

/** @param {StandInRole} role @returns {HTMLVideoElement} */
export function createStandIn(role) {
  const element = document.createElement("video");
  roles.set(element, role);
  return Object.setPrototypeOf(element, prototype);
}

/** @param {HTMLVideoElement} element @returns {HTMLVideoElement} */
function wake(element) {
  const role = roles.get(element);
  roles.delete(element);
  Object.setPrototypeOf(element, HTMLVideoElement.prototype);
  role?.wake();
  return element;
}

/**
 * The token is gone: an ordinary video without a file is left, as in core, for the code that still holds the element.
 * @param {HTMLVideoElement} element
 */
export function dismiss(element) {
  if ( !roles.delete(element) ) return;
  Object.setPrototypeOf(element, HTMLVideoElement.prototype);
  element.src = ""; // As core does: play() is refused
}

const prototype = Object.create(HTMLVideoElement.prototype, describe());

/** Every property and method of a video, redirected. Taken from the browser, so that none is forgotten. */
function describe() {
  const result = {};
  for ( const owner of [HTMLMediaElement.prototype, HTMLVideoElement.prototype] ) {
    for ( const [name, {get, set, value}] of Object.entries(Object.getOwnPropertyDescriptors(owner)) ) {
      if ( get ) result[name] = {
        configurable: true,
        get() {
          return roles.get(this).video[name];
        },
        set: set && function(to) {
          const {video} = roles.get(this);
          if ( video[name] === to ) return;
          if ( COMMON.includes(name) ) video[name] = to;
          else wake(this)[name] = to;
        }
      };
      else if ( (typeof value === "function") && (name !== "constructor") ) result[name] = control(name);
    }
  }
  for ( const name of READING ) result[name] = {
    configurable: true,
    value(...args) {
      return roles.get(this).video[name](...args);
    }
  };
  result.play = {configurable: true, value: async () => {}};
  // Events come only to an element that plays by itself
  result.addEventListener = control("addEventListener");
  return result;
}

function control(name) {
  return {
    configurable: true,
    value(...args) {
      return wake(this)[name](...args);
    }
  };
}
