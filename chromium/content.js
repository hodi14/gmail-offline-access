"use strict";
(() => {
  // src/shared/constants.ts
  var ADAPTER_VERSION = 1;
  var DEFAULT_BYTE_BUDGET = 250 * 1024 * 1024;
  var MIN_BYTE_BUDGET = 50 * 1024 * 1024;
  var MAX_BYTE_BUDGET = 5 * 1024 * 1024 * 1024;
  var MAX_TEXT_BYTES = 2 * 1024 * 1024;
  var MAX_HTML_BYTES = 2 * 1024 * 1024;
  var MAX_CONVERSATION_BYTES = 8 * 1024 * 1024;
  var MAX_SNAPSHOT_LIST_ROWS = 1e3;
  var MAX_SNAPSHOT_MESSAGES = 500;
  var MAX_SUBJECT_CHARS = 1e3;
  var MAX_SNIPPET_CHARS = 2e3;
  var MAX_PARTICIPANTS = 50;
  var MAX_LABELS = 50;
  var MAX_ATTACHMENTS = 50;
  var CAPTURE_DEBOUNCE_MS = 1800;
  var CAPTURE_MAX_WAIT_MS = 5e3;
  var HIDDEN_CAPTURE_DELAY_MS = 3e4;
  var MAX_SEARCH_CACHE_CHARS = 32 * 1024 * 1024;
  var KDF_MIN_MEMORY_KIB = 8 * 1024;
  var KDF_MAX_MEMORY_KIB = 512 * 1024;

  // src/shared/fingerprint.ts
  function hashString(value) {
    let h1 = 2166136261;
    let h2 = 2654435769;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 16777619);
      h2 = Math.imul(h2 ^ code + i, 2246822507);
    }
    const hex = (n) => (n >>> 0).toString(16).padStart(8, "0");
    return hex(h1) + hex(h2);
  }
  function stable(key, value) {
    if (key === "capturedAt" || key === "selectorHealth") return void 0;
    if ((key === "latestDate" || key === "date") && this.dateSource === "capture") {
      return void 0;
    }
    return value;
  }
  function snapshotFingerprint(snapshot) {
    return hashString(JSON.stringify(snapshot, stable));
  }

  // src/shared/protocol.ts
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isFingerprint(value) {
    return typeof value === "string" && /^[a-f0-9]{16}$/.test(value);
  }
  function isCaptureRequest(value) {
    return isRecord(value) && value.type === "capture.request" && typeof value.generation === "number" && Number.isInteger(value.generation) && typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 100 && (value.knownFingerprint === void 0 || isFingerprint(value.knownFingerprint));
  }

  // src/platform/browser.ts
  function getApi() {
    const globalObject = globalThis;
    const api = globalObject.browser ?? globalObject.chrome;
    if (!api) throw new Error("extension-api-unavailable");
    return api;
  }

  // src/shared/account.ts
  function accountEmail(label) {
    const found = label?.match(/[^\s@()<>,;:"]+@[^\s@()<>,;:"]+/g);
    return found ? found[found.length - 1].toLowerCase() : null;
  }

  // node_modules/dompurify/dist/purify.es.mjs
  function _OverloadYield(e, d) {
    this.v = e, this.k = d;
  }
  function _arrayLikeToArray(r, a) {
    (null == a || a > r.length) && (a = r.length);
    for (var e = 0, n = Array(a); e < a; e++) n[e] = r[e];
    return n;
  }
  function _iterableToArrayLimit(r, l) {
    var t = null == r ? null : "undefined" != typeof Symbol && r[Symbol.iterator] || r["@@iterator"];
    if (Array.isArray(r) && (null == t || t === ("undefined" != typeof Symbol && [][Symbol.iterator]) || t === []["@@iterator"])) return r;
    if (null != t) {
      var e, n, i, a, o = [], u = true, f = false;
      try {
        if (i = (t = t.call(r)).next, 0 === l) {
          if (Object(t) !== t) return;
          u = false;
        } else for (; !(u = (e = i.call(t)).done) && (o.push(e.value), o.length !== l); u = true) ;
      } catch (r2) {
        f = true, n = r2;
      } finally {
        try {
          if (!u && null != (a = t.return) && (a = a.call(t), Object(a) !== a)) return;
        } finally {
          if (f) throw n;
        }
      }
      return o;
    }
  }
  function _nonIterableRest() {
    throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method.");
  }
  function _slicedToArray(r, e) {
    return _iterableToArrayLimit(r, e) || _unsupportedIterableToArray(r, e) || _nonIterableRest();
  }
  function _unsupportedIterableToArray(r, a) {
    if (r) {
      if ("string" == typeof r) return _arrayLikeToArray(r, a);
      var t = {}.toString.call(r).slice(8, -1);
      return "Object" === t && r.constructor && (t = r.constructor.name), "Map" === t || "Set" === t ? Array.from(r) : "Arguments" === t || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t) ? _arrayLikeToArray(r, a) : void 0;
    }
  }
  function AsyncGenerator(e) {
    var t, n;
    function resume(t2, n2) {
      try {
        var r = e[t2](n2), o = r.value, u = o instanceof _OverloadYield;
        Promise.resolve(u ? o.v : o).then(function(n3) {
          if (u) {
            var i = "return" === t2 && o.k ? t2 : "next";
            if (!o.k || n3.done) return resume(i, n3);
            n3 = e[i](n3).value;
          }
          settle(!!r.done, n3);
        }, function(e2) {
          resume("throw", e2);
        });
      } catch (e2) {
        settle(2, e2);
      }
    }
    function settle(e2, r) {
      2 === e2 ? t.reject(r) : t.resolve({
        value: r,
        done: e2
      }), (t = t.next) ? resume(t.key, t.arg) : n = null;
    }
    this._invoke = function(e2, r) {
      return new Promise(function(o, u) {
        var i = {
          key: e2,
          arg: r,
          resolve: o,
          reject: u,
          next: null
        };
        n ? n = n.next = i : (t = n = i, resume(e2, r));
      });
    }, "function" != typeof e.return && (this.return = void 0);
  }
  AsyncGenerator.prototype["function" == typeof Symbol && Symbol.asyncIterator || "@@asyncIterator"] = function() {
    return this;
  }, AsyncGenerator.prototype.next = function(e) {
    return this._invoke("next", e);
  }, AsyncGenerator.prototype.throw = function(e) {
    return this._invoke("throw", e);
  }, AsyncGenerator.prototype.return = function(e) {
    return this._invoke("return", e);
  };
  var entries = Object.entries;
  var objectKeys = Object.keys;
  var setPrototypeOf = Object.setPrototypeOf;
  var getPrototypeOf = Object.getPrototypeOf;
  var getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  var freeze = Object.freeze;
  var seal = Object.seal;
  var create = Object.create;
  var apply = Reflect.apply;
  var construct = Reflect.construct;
  var NODE_TYPE = {
    element: 1,
    text: 3,
    processingInstruction: 7,
    comment: 8,
    document: 9,
    documentFragment: 11
  };
  var arrayForEach = unapply(Array.prototype.forEach);
  var arrayLastIndexOf = unapply(Array.prototype.lastIndexOf);
  var arrayPop = unapply(Array.prototype.pop);
  var arrayPush = unapply(Array.prototype.push);
  var arraySlice = unapply(Array.prototype.slice);
  var arraySplice = unapply(Array.prototype.splice);
  var arrayIsArray = Array.isArray;
  var setCreate = unconstruct(Set);
  var setAdd = unapply(Set.prototype.add);
  var setHas = unapply(Set.prototype.has);
  var setDelete = unapply(Set.prototype.delete);
  var mapCreate = unconstruct(Map);
  var mapGet = unapply(Map.prototype.get);
  var mapSet = unapply(Map.prototype.set);
  var stringToLowerCase = unapply(String.prototype.toLowerCase);
  var stringToString = unapply(String.prototype.toString);
  var stringMatch = unapply(String.prototype.match);
  var stringReplace = unapply(String.prototype.replace);
  var stringIndexOf = unapply(String.prototype.indexOf);
  var stringTrim = unapply(String.prototype.trim);
  var numberToString = unapply(Number.prototype.toString);
  var booleanToString = unapply(Boolean.prototype.toString);
  var bigintToString = typeof BigInt === "undefined" ? null : unapply(BigInt.prototype.toString);
  var symbolToString = typeof Symbol === "undefined" ? null : unapply(Symbol.prototype.toString);
  var objectHasOwnProperty = unapply(Object.prototype.hasOwnProperty);
  var objectToString = unapply(Object.prototype.toString);
  var regExpTestRaw = RegExp.prototype.test;
  var regExpTest = function regExpTest2(regExp, value) {
    if (regExp instanceof RegExp) regExp.lastIndex = 0;
    return apply(regExpTestRaw, regExp, [value]);
  };
  var typeErrorCreate = unconstruct(TypeError);
  function unapply(func) {
    return function(thisArg) {
      for (var _len = arguments.length, args = new Array(_len > 1 ? _len - 1 : 0), _key = 1; _key < _len; _key++) args[_key - 1] = arguments[_key];
      return apply(func, thisArg, args);
    };
  }
  function unconstruct(Func) {
    return function() {
      for (var _len2 = arguments.length, args = new Array(_len2), _key2 = 0; _key2 < _len2; _key2++) args[_key2] = arguments[_key2];
      return construct(Func, args);
    };
  }
  function addToSet(set, array) {
    let transformCaseFunc = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : stringToLowerCase;
    setPrototypeOf(set, null);
    if (!arrayIsArray(array)) return set;
    let l = array.length;
    while (l--) {
      const element = array[l];
      set[typeof element === "string" ? transformCaseFunc(element) : element] = true;
    }
    return set;
  }
  function cleanArray(array) {
    const copy = [];
    for (let index = 0; index < array.length; index++) copy[index] = objectHasOwnProperty(array, index) ? array[index] : null;
    return copy;
  }
  function clone(object) {
    const newObject = create(null);
    for (const _ref of entries(object)) {
      var _ref2 = _slicedToArray(_ref, 2);
      const property = _ref2[0];
      const value = _ref2[1];
      if (arrayIsArray(value)) newObject[property] = cleanArray(value);
      else if (value && typeof value === "object" && value.constructor === Object) newObject[property] = clone(value);
      else newObject[property] = value;
    }
    return newObject;
  }
  function cloneSet(set) {
    const newSet = create(null);
    const keys = objectKeys(set);
    let l = keys.length;
    while (l--) newSet[keys[l]] = set[keys[l]];
    return newSet;
  }
  function stringifyValue(value) {
    switch (typeof value) {
      case "string":
        return value;
      case "number":
        return numberToString(value);
      case "boolean":
        return booleanToString(value);
      case "bigint":
        return bigintToString ? bigintToString(value) : "0";
      case "symbol":
        return symbolToString ? symbolToString(value) : "Symbol()";
      case "undefined":
        return objectToString(value);
      case "function":
      case "object": {
        if (value === null) return objectToString(value);
        const valueAsRecord = value;
        const valueToString = lookupGetter(valueAsRecord, "toString");
        if (typeof valueToString === "function") {
          const stringified = valueToString(valueAsRecord);
          return typeof stringified === "string" ? stringified : objectToString(stringified);
        }
        return objectToString(value);
      }
      default:
        return objectToString(value);
    }
  }
  function lookupGetter(object, prop) {
    while (object !== null) {
      const desc = getOwnPropertyDescriptor(object, prop);
      if (desc) {
        if (desc.get) return unapply(desc.get);
        if (typeof desc.value === "function") return unapply(desc.value);
      }
      object = getPrototypeOf(object);
    }
    function fallbackValue() {
      return null;
    }
    return fallbackValue;
  }
  function lookupAccessor(object, prop) {
    while (object !== null) {
      const desc = getOwnPropertyDescriptor(object, prop);
      if (desc) return desc.get ? unapply(desc.get) : null;
      object = getPrototypeOf(object);
    }
    return null;
  }
  function isRegex(value) {
    if (!value) return false;
    try {
      regExpTest(value, "");
      return true;
    } catch (_unused) {
      return false;
    }
  }
  var html$1 = freeze([
    "a",
    "abbr",
    "acronym",
    "address",
    "area",
    "article",
    "aside",
    "audio",
    "b",
    "bdi",
    "bdo",
    "big",
    "blink",
    "blockquote",
    "body",
    "br",
    "button",
    "canvas",
    "caption",
    "center",
    "cite",
    "code",
    "col",
    "colgroup",
    "content",
    "data",
    "datalist",
    "dd",
    "decorator",
    "del",
    "details",
    "dfn",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "element",
    "em",
    "fieldset",
    "figcaption",
    "figure",
    "font",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hgroup",
    "hr",
    "html",
    "i",
    "img",
    "input",
    "ins",
    "kbd",
    "label",
    "legend",
    "li",
    "main",
    "map",
    "mark",
    "marquee",
    "menu",
    "menuitem",
    "meter",
    "nav",
    "nobr",
    "ol",
    "optgroup",
    "option",
    "output",
    "p",
    "picture",
    "pre",
    "progress",
    "q",
    "rp",
    "rt",
    "ruby",
    "s",
    "samp",
    "search",
    "section",
    "select",
    "shadow",
    "slot",
    "small",
    "source",
    "spacer",
    "span",
    "strike",
    "strong",
    "style",
    "sub",
    "summary",
    "sup",
    "table",
    "tbody",
    "td",
    "template",
    "textarea",
    "tfoot",
    "th",
    "thead",
    "time",
    "tr",
    "track",
    "tt",
    "u",
    "ul",
    "var",
    "video",
    "wbr"
  ]);
  var svg$1 = freeze([
    "svg",
    "a",
    "altglyph",
    "altglyphdef",
    "altglyphitem",
    "animatecolor",
    "animatemotion",
    "animatetransform",
    "circle",
    "clippath",
    "defs",
    "desc",
    "ellipse",
    "filter",
    "font",
    "g",
    "glyph",
    "glyphref",
    "hkern",
    "image",
    "line",
    "lineargradient",
    "marker",
    "mask",
    "metadata",
    "mpath",
    "path",
    "pattern",
    "polygon",
    "polyline",
    "radialgradient",
    "rect",
    "stop",
    "style",
    "switch",
    "symbol",
    "text",
    "textpath",
    "title",
    "tref",
    "tspan",
    "view",
    "vkern"
  ]);
  var svgFilters = freeze([
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feFuncA",
    "feFuncB",
    "feFuncG",
    "feFuncR",
    "feGaussianBlur",
    "feImage",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "fePointLight",
    "feSpecularLighting",
    "feSpotLight",
    "feTile",
    "feTurbulence"
  ]);
  var svgDisallowed = freeze([
    "animate",
    "color-profile",
    "cursor",
    "discard",
    "font-face",
    "font-face-format",
    "font-face-name",
    "font-face-src",
    "font-face-uri",
    "foreignobject",
    "hatch",
    "hatchpath",
    "mesh",
    "meshgradient",
    "meshpatch",
    "meshrow",
    "missing-glyph",
    "script",
    "set",
    "solidcolor",
    "unknown",
    "use"
  ]);
  var mathMl$1 = freeze([
    "math",
    "menclose",
    "merror",
    "mfenced",
    "mfrac",
    "mglyph",
    "mi",
    "mlabeledtr",
    "mmultiscripts",
    "mn",
    "mo",
    "mover",
    "mpadded",
    "mphantom",
    "mroot",
    "mrow",
    "ms",
    "mspace",
    "msqrt",
    "mstyle",
    "msub",
    "msup",
    "msubsup",
    "mtable",
    "mtd",
    "mtext",
    "mtr",
    "munder",
    "munderover",
    "mprescripts"
  ]);
  var mathMlDisallowed = freeze([
    "maction",
    "maligngroup",
    "malignmark",
    "mlongdiv",
    "mscarries",
    "mscarry",
    "msgroup",
    "mstack",
    "msline",
    "msrow",
    "semantics",
    "annotation",
    "annotation-xml",
    "none"
  ]);
  var text = freeze(["#text"]);
  var html = freeze([
    "accept",
    "action",
    "align",
    "alt",
    "autocapitalize",
    "autocomplete",
    "autopictureinpicture",
    "autoplay",
    "background",
    "bgcolor",
    "border",
    "capture",
    "cellpadding",
    "cellspacing",
    "checked",
    "cite",
    "class",
    "clear",
    "color",
    "cols",
    "colspan",
    "command",
    "commandfor",
    "controls",
    "controlslist",
    "coords",
    "crossorigin",
    "datetime",
    "decoding",
    "default",
    "dir",
    "disabled",
    "disablepictureinpicture",
    "disableremoteplayback",
    "download",
    "draggable",
    "enctype",
    "enterkeyhint",
    "exportparts",
    "face",
    "for",
    "headers",
    "height",
    "hidden",
    "high",
    "href",
    "hreflang",
    "id",
    "inert",
    "inputmode",
    "integrity",
    "ismap",
    "kind",
    "label",
    "lang",
    "list",
    "loading",
    "loop",
    "low",
    "max",
    "maxlength",
    "media",
    "method",
    "min",
    "minlength",
    "multiple",
    "muted",
    "name",
    "nonce",
    "noshade",
    "novalidate",
    "nowrap",
    "open",
    "optimum",
    "part",
    "pattern",
    "placeholder",
    "playsinline",
    "popover",
    "popovertarget",
    "popovertargetaction",
    "poster",
    "preload",
    "pubdate",
    "radiogroup",
    "readonly",
    "rel",
    "required",
    "rev",
    "reversed",
    "role",
    "rows",
    "rowspan",
    "spellcheck",
    "scope",
    "selected",
    "shape",
    "size",
    "sizes",
    "slot",
    "span",
    "srclang",
    "start",
    "src",
    "srcset",
    "step",
    "style",
    "summary",
    "tabindex",
    "title",
    "translate",
    "type",
    "usemap",
    "valign",
    "value",
    "width",
    "wrap",
    "xmlns"
  ]);
  var svg = freeze([
    "accent-height",
    "accumulate",
    "additive",
    "alignment-baseline",
    "amplitude",
    "ascent",
    "attributename",
    "attributetype",
    "azimuth",
    "basefrequency",
    "baseline-shift",
    "begin",
    "bias",
    "by",
    "class",
    "clip",
    "clippathunits",
    "clip-path",
    "clip-rule",
    "color",
    "color-interpolation",
    "color-interpolation-filters",
    "color-profile",
    "color-rendering",
    "cx",
    "cy",
    "d",
    "dx",
    "dy",
    "diffuseconstant",
    "direction",
    "display",
    "divisor",
    "dominant-baseline",
    "dur",
    "edgemode",
    "elevation",
    "end",
    "exponent",
    "fill",
    "fill-opacity",
    "fill-rule",
    "filter",
    "filterunits",
    "flood-color",
    "flood-opacity",
    "font-family",
    "font-size",
    "font-size-adjust",
    "font-stretch",
    "font-style",
    "font-variant",
    "font-weight",
    "fx",
    "fy",
    "g1",
    "g2",
    "glyph-name",
    "glyphref",
    "gradientunits",
    "gradienttransform",
    "height",
    "href",
    "id",
    "image-rendering",
    "in",
    "in2",
    "intercept",
    "k",
    "k1",
    "k2",
    "k3",
    "k4",
    "kerning",
    "keypoints",
    "keysplines",
    "keytimes",
    "lang",
    "lengthadjust",
    "letter-spacing",
    "kernelmatrix",
    "kernelunitlength",
    "lighting-color",
    "local",
    "marker-end",
    "marker-mid",
    "marker-start",
    "markerheight",
    "markerunits",
    "markerwidth",
    "maskcontentunits",
    "maskunits",
    "max",
    "mask",
    "mask-type",
    "media",
    "method",
    "mode",
    "min",
    "name",
    "numoctaves",
    "offset",
    "operator",
    "opacity",
    "order",
    "orient",
    "orientation",
    "origin",
    "overflow",
    "paint-order",
    "path",
    "pathlength",
    "patterncontentunits",
    "patterntransform",
    "patternunits",
    "pointer-events",
    "points",
    "preservealpha",
    "preserveaspectratio",
    "primitiveunits",
    "r",
    "rx",
    "ry",
    "radius",
    "refx",
    "refy",
    "repeatcount",
    "repeatdur",
    "restart",
    "result",
    "rotate",
    "scale",
    "seed",
    "shape-rendering",
    "slope",
    "specularconstant",
    "specularexponent",
    "spreadmethod",
    "startoffset",
    "stddeviation",
    "stitchtiles",
    "stop-color",
    "stop-opacity",
    "stroke-dasharray",
    "stroke-dashoffset",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
    "stroke-opacity",
    "stroke",
    "stroke-width",
    "style",
    "surfacescale",
    "systemlanguage",
    "tabindex",
    "tablevalues",
    "targetx",
    "targety",
    "transform",
    "transform-origin",
    "text-anchor",
    "text-decoration",
    "text-orientation",
    "text-rendering",
    "textlength",
    "type",
    "u1",
    "u2",
    "unicode",
    "values",
    "vector-effect",
    "viewbox",
    "visibility",
    "version",
    "vert-adv-y",
    "vert-origin-x",
    "vert-origin-y",
    "width",
    "word-spacing",
    "wrap",
    "writing-mode",
    "xchannelselector",
    "ychannelselector",
    "x",
    "x1",
    "x2",
    "xmlns",
    "y",
    "y1",
    "y2",
    "z",
    "zoomandpan"
  ]);
  var mathMl = freeze([
    "accent",
    "accentunder",
    "align",
    "bevelled",
    "close",
    "columnalign",
    "columnlines",
    "columnspacing",
    "columnspan",
    "denomalign",
    "depth",
    "dir",
    "display",
    "displaystyle",
    "encoding",
    "fence",
    "frame",
    "height",
    "href",
    "id",
    "largeop",
    "length",
    "linethickness",
    "lquote",
    "lspace",
    "mathbackground",
    "mathcolor",
    "mathsize",
    "mathvariant",
    "maxsize",
    "minsize",
    "movablelimits",
    "notation",
    "numalign",
    "open",
    "rowalign",
    "rowlines",
    "rowspacing",
    "rowspan",
    "rspace",
    "rquote",
    "scriptlevel",
    "scriptminsize",
    "scriptsizemultiplier",
    "selection",
    "separator",
    "separators",
    "stretchy",
    "subscriptshift",
    "supscriptshift",
    "symmetric",
    "voffset",
    "width",
    "xmlns"
  ]);
  var xml = freeze([
    "xlink:href",
    "xml:id",
    "xlink:title",
    "xml:space",
    "xmlns:xlink"
  ]);
  var MUSTACHE_EXPR = seal(/{{[\w\W]*|^[\w\W]*}}/g);
  var ERB_EXPR = seal(/<%[\w\W]*|^[\w\W]*%>/g);
  var TMPLIT_EXPR = seal(/\${[\w\W]*/g);
  var TMPL_MARKER = seal(/{{|}}|\${|<%|%>/);
  var TMPL_MARKER_TRAILING = seal(/[{}%$<]+$/g);
  var NON_WHITESPACE = seal(/[^\t\n\f\r ]/);
  var NUL = seal(/\u0000/g);
  var DATA_ATTR = seal(/^data-[\-\w.\u00B7-\uFFFF]+$/);
  var ARIA_ATTR = seal(/^aria-[\-\w]+$/);
  var IS_ALLOWED_URI = seal(/^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i);
  var IS_SCRIPT_OR_DATA = seal(/^(?:\w+script|data):/i);
  var ATTR_WHITESPACE = seal(/[\u0000-\u0020\u00A0\u1680\u180E\u2000-\u2029\u205F\u3000]/g);
  var DOCTYPE_NAME = seal(/^html$/i);
  var CUSTOM_ELEMENT = seal(/^[a-z][.\w]*(-[.\w]+)+$/i);
  var ELEMENT_MARKUP_PROBE = seal(/<[/\w!]/g);
  var COMMENT_MARKUP_PROBE = seal(/<[/\w]/g);
  var COMMENT_UNSAFE = seal(/<[/\w]|^-?>|--!?>|<!-$/g);
  var FALLBACK_TAG_CLOSE = seal(/<\/no(script|embed|frames)/i);
  var SELF_CLOSING_TAG = seal(/\/>/i);
  var ATTR_VALUE_BREAKOUT = seal(/((--!?|])>)|<\/(style|script|title|xmp|textarea|noscript|iframe|noembed|noframes)/i);
  var LEADING_WHITESPACE = seal(/^[\r\n\t ]+/);
  function createInPlaceSanitizer(env) {
    const getAttributes = env.getAttributes, getChildNodes = env.getChildNodes, getParentNode = env.getParentNode, getShadowRoot = env.getShadowRoot, removeChild = env.removeChild, MutationObserver2 = env.MutationObserver, readNodeType = env.readNodeType, readNodeName = env.readNodeName, isDocumentFragment = env.isDocumentFragment, stripAttributeNode = env.stripAttributeNode, isPatchLinkageAttribute = env.isPatchLinkageAttribute, transformCase = env.transformCase, isAllowedAttribute = env.isAllowedAttribute, isSafeForXml = env.isSafeForXml, getRemoved = env.getRemoved, createNodeIterator = env.createNodeIterator, sanitizeNode = env.sanitizeNode, runShadowNodeHooks = env.runShadowNodeHooks;
    let visitedNodes = null;
    let returnCounts = null;
    const saveTracking = function saveTracking2() {
      return {
        visitedNodes,
        returnCounts
      };
    };
    const startTracking = function startTracking2() {
      visitedNodes = setCreate();
      returnCounts = mapCreate();
    };
    const restoreTracking = function restoreTracking2(saved) {
      visitedNodes = saved.visitedNodes;
      returnCounts = saved.returnCounts;
    };
    const walkTree = function walkTree2(root, visit) {
      let intoShadow = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : false;
      const stack = [root];
      while (stack.length > 0) {
        const node = stack.pop();
        if (visit(node) === false) continue;
        if (intoShadow && readNodeType(node) === NODE_TYPE.element) {
          const shadowRoot = getShadowRoot(node);
          if (isDocumentFragment(shadowRoot)) stack.push(shadowRoot);
        }
        const childNodes = getChildNodes(node);
        if (childNodes) for (let i = childNodes.length - 1; i >= 0; --i) stack.push(childNodes[i]);
      }
    };
    const stripAttributes = function stripAttributes2(element, keepAllowed) {
      const attributes = getAttributes(element);
      if (!attributes) return;
      for (let i = attributes.length - 1; i >= 0; --i) {
        const attribute = attributes[i];
        const name = attribute && attribute.name;
        if (typeof name === "string" && !(keepAllowed && isAllowedAttribute(name))) stripAttributeNode(element, attribute, name);
      }
    };
    const neutralizeSubtree = function neutralizeSubtree2(root) {
      walkTree(root, (node) => {
        if (readNodeType(node) === NODE_TYPE.element) stripAttributes(node, true);
      });
    };
    const neutralizeRoot = function neutralizeRoot2(root) {
      neutralizeSubtree(root);
      const childNodes = getChildNodes(root);
      if (childNodes) arrayForEach(arraySlice(childNodes), (child) => {
        try {
          removeChild(root, child);
        } catch (_) {
        }
      });
      if (readNodeType(root) === NODE_TYPE.element) stripAttributes(root, false);
    };
    const collectLiveNodes = function collectLiveNodes2(root) {
      const nodes = [];
      walkTree(root, (node) => {
        nodes.push(node);
      }, true);
      return nodes;
    };
    const observeMirrorTargets = function observeMirrorTargets2(before) {
      let observer = null;
      if (!MutationObserver2) return observer;
      arrayForEach(before, (node) => {
        if (readNodeType(node) === NODE_TYPE.element && transformCase(readNodeName(node)) === "selectedcontent") {
          observer = observer || new MutationObserver2(() => void 0);
          observer.observe(node, { childList: true });
        }
      });
      return observer;
    };
    const neutralizeMirrorCopies = function neutralizeMirrorCopies2(observer) {
      arrayForEach(observer.takeRecords(), (record) => {
        arrayForEach(record.addedNodes, neutralizeSubtree);
        arrayForEach(record.removedNodes, neutralizeSubtree);
      });
      observer.disconnect();
    };
    const neutralizeEscapedElements = function neutralizeEscapedElements2(root, before) {
      const reachable = setCreate();
      arrayForEach(collectLiveNodes(root), (node) => {
        if (readNodeType(node) === NODE_TYPE.element) setAdd(reachable, node);
      });
      arrayForEach(before, (node) => {
        if (readNodeType(node) === NODE_TYPE.element && !setHas(reachable, node)) stripAttributes(node, true);
      });
    };
    const neutralizeDiscarded = function neutralizeDiscarded2(root, before) {
      let rootRemoved = false;
      arrayForEach(getRemoved(), (entry) => {
        if (entry.element) {
          rootRemoved = rootRemoved || entry.element === root;
          neutralizeSubtree(entry.element);
        }
      });
      neutralizeEscapedElements(root, before);
      return rootRemoved;
    };
    const failClosed = function failClosed2(root, before) {
      neutralizeRoot(root);
      neutralizeDiscarded(root, before);
    };
    const MAX_UNVISITED_ROUNDS = 8;
    const TREE_KEPT_CHANGING = "the tree kept changing during in-place sanitization; refusing to return it";
    const markVisited = function markVisited2(node) {
      if (!visitedNodes) return;
      setAdd(visitedNodes, node);
      const returns = mapGet(returnCounts, node);
      if (returns === void 0) return;
      if (returns >= MAX_UNVISITED_ROUNDS) throw typeErrorCreate(TREE_KEPT_CHANGING);
      mapSet(returnCounts, node, returns + 1);
    };
    const unmarkVisited = function unmarkVisited2(node) {
      if (!visitedNodes) return;
      setDelete(visitedNodes, node);
      if (mapGet(returnCounts, node) === void 0) mapSet(returnCounts, node, 0);
    };
    const sanitizeUnvisitedIn = function sanitizeUnvisitedIn2(container, inShadow, root, original) {
      const iterator = createNodeIterator(container);
      let node;
      while (node = iterator.nextNode()) {
        if (!setHas(original, node) || setHas(visitedNodes, node)) continue;
        if (inShadow) runShadowNodeHooks(node);
        sanitizeNode(node, root);
      }
    };
    return {
      saveTracking,
      startTracking,
      restoreTracking,
      markVisited,
      unmarkVisited,
      neutralizeSubtree,
      neutralizePatchLinkage: function neutralizePatchLinkage(root) {
        if (!isSafeForXml()) return;
        walkTree(root, (node) => {
          const nodeType = readNodeType(node);
          if (nodeType === NODE_TYPE.processingInstruction || nodeType === NODE_TYPE.comment && regExpTest(COMMENT_MARKUP_PROBE, node.data)) {
            const parentNode = node === root ? null : getParentNode(node);
            if (parentNode) {
              arrayPush(getRemoved(), { element: node });
              removeChild(parentNode, node);
            }
            return false;
          }
          if (nodeType === NODE_TYPE.element) {
            const element = node;
            const lcTag = transformCase(readNodeName(node));
            try {
              if (element.hasAttribute && element.hasAttribute("patchsrc")) element.removeAttribute("patchsrc");
              if (element.hasAttribute && element.hasAttribute("for") && isPatchLinkageAttribute("for", lcTag)) element.removeAttribute("for");
            } catch (_) {
            }
          }
          return true;
        });
      },
      collectLiveNodes,
      observeMirrorTargets,
      neutralizeMirrorCopies,
      sanitizeUnvisitedNodes: function sanitizeUnvisitedNodes(root, before) {
        const visited = visitedNodes;
        let original = null;
        const getOriginal = () => {
          if (!original) {
            original = setCreate();
            arrayForEach(before, (beforeNode) => {
              setAdd(original, beforeNode);
            });
          }
          return original;
        };
        for (let round = 0; ; round++) {
          const live = collectLiveNodes(root);
          const containers = [root];
          let pending = false;
          arrayForEach(live, (node) => {
            if (readNodeType(node) === NODE_TYPE.documentFragment) arrayPush(containers, node);
            else if (!pending && !setHas(visited, node)) pending = setHas(getOriginal(), node);
          });
          if (!pending) return;
          if (round >= MAX_UNVISITED_ROUNDS) throw typeErrorCreate(TREE_KEPT_CHANGING);
          arrayForEach(containers, (container, index) => {
            sanitizeUnvisitedIn(container, index > 0, root, getOriginal());
          });
        }
      },
      neutralizeDiscarded,
      failClosed
    };
  }
  var LITERAL_TEXT_ELEMENTS = freeze(addToSet({}, [
    "style",
    "script",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "plaintext",
    "noscript"
  ]));
  var ESCAPABLE_TEXT_ELEMENTS = freeze(addToSet({}, ["textarea", "title"]));
  var VOID_ELEMENTS = freeze(addToSet({}, [
    "area",
    "base",
    "basefont",
    "bgsound",
    "br",
    "col",
    "embed",
    "frame",
    "hr",
    "img",
    "input",
    "keygen",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr"
  ]));
  var getGlobal = function getGlobal2() {
    return typeof window === "undefined" ? null : window;
  };
  var _createTrustedTypesPolicy = function _createTrustedTypesPolicy2(trustedTypes, purifyHostElement) {
    if (typeof trustedTypes !== "object" || typeof trustedTypes.createPolicy !== "function") return null;
    let suffix = null;
    const ATTR_NAME = "data-tt-policy-suffix";
    if (purifyHostElement && purifyHostElement.hasAttribute(ATTR_NAME)) suffix = purifyHostElement.getAttribute(ATTR_NAME);
    const policyName = "dompurify" + (suffix ? "#" + suffix : "");
    try {
      return trustedTypes.createPolicy(policyName, {
        createHTML(html2) {
          return html2;
        },
        createScriptURL(scriptUrl) {
          return scriptUrl;
        }
      });
    } catch (_) {
      console.warn("TrustedTypes policy " + policyName + " could not be created.");
      return null;
    }
  };
  var _createHooksMap = function _createHooksMap2() {
    return {
      afterSanitizeAttributes: [],
      afterSanitizeElements: [],
      afterSanitizeShadowDOM: [],
      beforeSanitizeAttributes: [],
      beforeSanitizeElements: [],
      beforeSanitizeShadowDOM: [],
      uponSanitizeAttribute: [],
      uponSanitizeElement: [],
      uponSanitizeShadowNode: []
    };
  };
  var _resolveSetOption = function _resolveSetOption2(cfg, key, fallback, options) {
    return objectHasOwnProperty(cfg, key) && arrayIsArray(cfg[key]) ? addToSet(options.base ? cloneSet(options.base) : {}, cfg[key], options.transform) : fallback;
  };
  var _resolveObjectOption = function _resolveObjectOption2(cfg, key, fallback) {
    const value = objectHasOwnProperty(cfg, key) ? cfg[key] : void 0;
    return value && typeof value === "object" ? clone(value) : fallback;
  };
  function createDOMPurify() {
    let window2 = arguments.length > 0 && arguments[0] !== void 0 ? arguments[0] : getGlobal();
    const DOMPurify = (root) => createDOMPurify(root);
    DOMPurify.version = "3.5.2";
    DOMPurify.removed = [];
    if (!window2 || !window2.document || window2.document.nodeType !== NODE_TYPE.document || !window2.Element) {
      DOMPurify.isSupported = false;
      return DOMPurify;
    }
    let document2 = window2.document;
    const originalDocument = document2;
    const HTMLTemplateElement = window2.HTMLTemplateElement, Node = window2.Node, Element = window2.Element, NodeFilter = window2.NodeFilter, DOMParser = window2.DOMParser, MutationObserver2 = window2.MutationObserver, trustedTypes = window2.trustedTypes;
    const ElementPrototype = Element.prototype;
    const removeChild = lookupGetter(ElementPrototype, "removeChild");
    const removeAttributeNode = lookupGetter(ElementPrototype, "removeAttributeNode");
    const getNextSibling = lookupGetter(ElementPrototype, "nextSibling");
    const closest = lookupGetter(ElementPrototype, "closest");
    const getChildNodes = lookupGetter(ElementPrototype, "childNodes");
    const getParentNode = lookupGetter(ElementPrototype, "parentNode");
    const getShadowRoot = lookupGetter(ElementPrototype, "shadowRoot");
    const getAttributes = lookupGetter(ElementPrototype, "attributes");
    const getNodeType = Node && Node.prototype ? lookupGetter(Node.prototype, "nodeType") : null;
    const getNodeName = Node && Node.prototype ? lookupGetter(Node.prototype, "nodeName") : null;
    const getOwnerDocument = Node && Node.prototype ? lookupGetter(Node.prototype, "ownerDocument") : null;
    const _readNodeType = function _readNodeType2(node) {
      return getNodeType ? getNodeType(node) : node.nodeType;
    };
    const _readNodeName = function _readNodeName2(node) {
      return getNodeName ? getNodeName(node) : node.nodeName;
    };
    const hostScript = originalDocument.currentScript;
    const currentScript = hostScript && getNodeName && stringToLowerCase(getNodeName(hostScript)) === "script" ? hostScript : null;
    const getNamespaceURI = lookupAccessor(ElementPrototype, "namespaceURI");
    const _readNamespaceURI = function _readNamespaceURI2(element) {
      return getNamespaceURI ? getNamespaceURI(element) : element.namespaceURI;
    };
    const _readAttributes = function _readAttributes2(node) {
      return _readNodeType(node) === NODE_TYPE.element ? getAttributes(node) : null;
    };
    if (typeof HTMLTemplateElement === "function") {
      const template = document2.createElement("template");
      if (template.content && template.content.ownerDocument) document2 = template.content.ownerDocument;
    }
    let trustedTypesPolicy;
    let emptyHTML = "";
    let defaultTrustedTypesPolicy;
    let defaultTrustedTypesPolicyResolved = false;
    let IN_TRUSTED_TYPES_POLICY = 0;
    const _assertNotInTrustedTypesPolicy = function _assertNotInTrustedTypesPolicy2() {
      if (IN_TRUSTED_TYPES_POLICY > 0) throw typeErrorCreate('A configured TRUSTED_TYPES_POLICY callback (createHTML or createScriptURL) must not call DOMPurify.sanitize, as that causes infinite recursion. Do not pass a policy whose callbacks wrap DOMPurify as TRUSTED_TYPES_POLICY; see the "DOMPurify and Trusted Types" section of the README.');
    };
    const _callTrustedTypesPolicy = function _callTrustedTypesPolicy2(method, value) {
      _assertNotInTrustedTypesPolicy();
      IN_TRUSTED_TYPES_POLICY++;
      try {
        return trustedTypesPolicy[method](value);
      } finally {
        IN_TRUSTED_TYPES_POLICY--;
      }
    };
    const _createTrustedHTML = function _createTrustedHTML2(html2) {
      return _callTrustedTypesPolicy("createHTML", html2);
    };
    const _createTrustedScriptURL = function _createTrustedScriptURL2(scriptUrl) {
      return _callTrustedTypesPolicy("createScriptURL", scriptUrl);
    };
    const _signOutput = function _signOutput2(html2) {
      return trustedTypesPolicy && RETURN_TRUSTED_TYPE ? _createTrustedHTML(html2) : html2;
    };
    const _getDefaultTrustedTypesPolicy = function _getDefaultTrustedTypesPolicy2() {
      if (!defaultTrustedTypesPolicyResolved) {
        defaultTrustedTypesPolicy = _createTrustedTypesPolicy(trustedTypes, currentScript);
        defaultTrustedTypesPolicyResolved = true;
      }
      return defaultTrustedTypesPolicy;
    };
    const _document = document2, implementation = _document.implementation, createNodeIterator = _document.createNodeIterator, createDocumentFragment = _document.createDocumentFragment, getElementsByTagName = _document.getElementsByTagName;
    const importNode = originalDocument.importNode;
    let hooks = _createHooksMap();
    DOMPurify.isSupported = Boolean(implementation) && typeof implementation.createDocument === "function";
    const MUSTACHE_EXPR$1 = MUSTACHE_EXPR, ERB_EXPR$1 = ERB_EXPR, TMPLIT_EXPR$1 = TMPLIT_EXPR, DATA_ATTR$1 = DATA_ATTR, ARIA_ATTR$1 = ARIA_ATTR, IS_SCRIPT_OR_DATA$1 = IS_SCRIPT_OR_DATA, ATTR_WHITESPACE$1 = ATTR_WHITESPACE, CUSTOM_ELEMENT$1 = CUSTOM_ELEMENT;
    let IS_ALLOWED_URI$1 = IS_ALLOWED_URI;
    let ALLOWED_TAGS = null;
    const DEFAULT_ALLOWED_TAGS = addToSet({}, [
      ...html$1,
      ...svg$1,
      ...svgFilters,
      ...mathMl$1,
      ...text
    ]);
    let ALLOWED_ATTR = null;
    const DEFAULT_ALLOWED_ATTR = addToSet({}, [
      ...html,
      ...svg,
      ...mathMl,
      ...xml
    ]);
    let CUSTOM_ELEMENT_HANDLING = null;
    let FORBID_TAGS = null;
    let FORBID_ATTR = null;
    let extraTagCheck = null;
    let extraAttrCheck = null;
    let ALLOW_ARIA_ATTR = true;
    let ALLOW_DATA_ATTR = true;
    let ALLOW_UNKNOWN_PROTOCOLS = false;
    let ALLOW_SELF_CLOSE_IN_ATTR = true;
    let SAFE_FOR_TEMPLATES = false;
    let SAFE_FOR_XML = true;
    let WHOLE_DOCUMENT = false;
    let SET_CONFIG = false;
    let SET_CONFIG_ALLOWED_TAGS = null;
    let SET_CONFIG_ALLOWED_ATTR = null;
    let FORCE_BODY = false;
    let RETURN_DOM = false;
    let RETURN_DOM_FRAGMENT = false;
    let RETURN_TRUSTED_TYPE = false;
    let SANITIZE_DOM = true;
    let SANITIZE_NAMED_PROPS = false;
    const SANITIZE_NAMED_PROPS_PREFIX = "user-content-";
    let KEEP_CONTENT = true;
    let IN_PLACE = false;
    let SANITIZED_SHADOW_ROOTS = null;
    let USE_PROFILES = false;
    let FORBID_CONTENTS = null;
    const DEFAULT_FORBID_CONTENTS = addToSet({}, [
      "annotation-xml",
      "audio",
      "colgroup",
      "desc",
      "foreignobject",
      "head",
      "iframe",
      "math",
      "mi",
      "mn",
      "mo",
      "ms",
      "mtext",
      "noembed",
      "noframes",
      "noscript",
      "plaintext",
      "script",
      "selectedcontent",
      "style",
      "svg",
      "template",
      "thead",
      "title",
      "video",
      "xmp"
    ]);
    let DATA_URI_TAGS = null;
    const DEFAULT_DATA_URI_TAGS = addToSet({}, [
      "audio",
      "video",
      "img",
      "source",
      "image",
      "track"
    ]);
    let URI_SAFE_ATTRIBUTES = null;
    const DEFAULT_URI_SAFE_ATTRIBUTES = addToSet({}, [
      "alt",
      "class",
      "for",
      "id",
      "label",
      "name",
      "pattern",
      "placeholder",
      "role",
      "summary",
      "title",
      "value",
      "style",
      "xmlns"
    ]);
    const MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML";
    const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
    const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
    let NAMESPACE = HTML_NAMESPACE;
    let ALLOWED_NAMESPACES = null;
    const DEFAULT_ALLOWED_NAMESPACES = addToSet({}, [
      MATHML_NAMESPACE,
      SVG_NAMESPACE,
      HTML_NAMESPACE
    ], stringToString);
    const DEFAULT_MATHML_TEXT_INTEGRATION_POINTS = freeze(addToSet({}, [
      "mi",
      "mo",
      "mn",
      "ms",
      "mtext"
    ]));
    let MATHML_TEXT_INTEGRATION_POINTS = null;
    const DEFAULT_HTML_INTEGRATION_POINTS = freeze(addToSet({}, ["annotation-xml"]));
    let HTML_INTEGRATION_POINTS = null;
    const DEFAULT_CUSTOM_ELEMENT_HANDLING = freeze(create(null));
    const COMMON_SVG_AND_HTML_ELEMENTS = addToSet({}, [
      "title",
      "style",
      "font",
      "a",
      "script"
    ]);
    let PARSER_MEDIA_TYPE = null;
    const SUPPORTED_PARSER_MEDIA_TYPES = ["application/xhtml+xml", "text/html"];
    const DEFAULT_PARSER_MEDIA_TYPE = "text/html";
    let transformCaseFunc = null;
    let CONFIG = null;
    let ACTIVE_CONFIG = null;
    const formElement = document2.createElement("form");
    const isRegexOrFunction = function isRegexOrFunction2(testValue) {
      return testValue instanceof RegExp || testValue instanceof Function;
    };
    const _parseConfig = function _parseConfig2() {
      let cfg = arguments.length > 0 && arguments[0] !== void 0 ? arguments[0] : {};
      if (!cfg || typeof cfg !== "object") cfg = {};
      cfg = clone(cfg);
      PARSER_MEDIA_TYPE = SUPPORTED_PARSER_MEDIA_TYPES.indexOf(cfg.PARSER_MEDIA_TYPE) === -1 ? DEFAULT_PARSER_MEDIA_TYPE : cfg.PARSER_MEDIA_TYPE;
      transformCaseFunc = PARSER_MEDIA_TYPE === "application/xhtml+xml" ? stringToString : stringToLowerCase;
      ALLOWED_TAGS = _resolveSetOption(cfg, "ALLOWED_TAGS", DEFAULT_ALLOWED_TAGS, { transform: transformCaseFunc });
      ALLOWED_ATTR = _resolveSetOption(cfg, "ALLOWED_ATTR", DEFAULT_ALLOWED_ATTR, { transform: transformCaseFunc });
      ALLOWED_NAMESPACES = _resolveSetOption(cfg, "ALLOWED_NAMESPACES", DEFAULT_ALLOWED_NAMESPACES, { transform: stringToString });
      URI_SAFE_ATTRIBUTES = _resolveSetOption(cfg, "ADD_URI_SAFE_ATTR", DEFAULT_URI_SAFE_ATTRIBUTES, {
        transform: transformCaseFunc,
        base: DEFAULT_URI_SAFE_ATTRIBUTES
      });
      DATA_URI_TAGS = _resolveSetOption(cfg, "ADD_DATA_URI_TAGS", DEFAULT_DATA_URI_TAGS, {
        transform: transformCaseFunc,
        base: DEFAULT_DATA_URI_TAGS
      });
      FORBID_CONTENTS = _resolveSetOption(cfg, "FORBID_CONTENTS", DEFAULT_FORBID_CONTENTS, { transform: transformCaseFunc });
      FORBID_TAGS = _resolveSetOption(cfg, "FORBID_TAGS", create(null), { transform: transformCaseFunc });
      FORBID_ATTR = _resolveSetOption(cfg, "FORBID_ATTR", create(null), { transform: transformCaseFunc });
      USE_PROFILES = objectHasOwnProperty(cfg, "USE_PROFILES") ? cfg.USE_PROFILES && typeof cfg.USE_PROFILES === "object" ? clone(cfg.USE_PROFILES) : cfg.USE_PROFILES : false;
      ALLOW_ARIA_ATTR = cfg.ALLOW_ARIA_ATTR !== false;
      ALLOW_DATA_ATTR = cfg.ALLOW_DATA_ATTR !== false;
      ALLOW_UNKNOWN_PROTOCOLS = cfg.ALLOW_UNKNOWN_PROTOCOLS || false;
      ALLOW_SELF_CLOSE_IN_ATTR = cfg.ALLOW_SELF_CLOSE_IN_ATTR !== false;
      SAFE_FOR_TEMPLATES = cfg.SAFE_FOR_TEMPLATES || false;
      SAFE_FOR_XML = cfg.SAFE_FOR_XML !== false;
      WHOLE_DOCUMENT = cfg.WHOLE_DOCUMENT || false;
      RETURN_DOM = cfg.RETURN_DOM || false;
      RETURN_DOM_FRAGMENT = cfg.RETURN_DOM_FRAGMENT || false;
      RETURN_TRUSTED_TYPE = cfg.RETURN_TRUSTED_TYPE || false;
      FORCE_BODY = cfg.FORCE_BODY || false;
      SANITIZE_DOM = cfg.SANITIZE_DOM !== false;
      SANITIZE_NAMED_PROPS = cfg.SANITIZE_NAMED_PROPS || false;
      KEEP_CONTENT = cfg.KEEP_CONTENT !== false;
      IN_PLACE = cfg.IN_PLACE || false;
      IS_ALLOWED_URI$1 = isRegex(cfg.ALLOWED_URI_REGEXP) ? cfg.ALLOWED_URI_REGEXP : IS_ALLOWED_URI;
      NAMESPACE = typeof cfg.NAMESPACE === "string" ? cfg.NAMESPACE : HTML_NAMESPACE;
      MATHML_TEXT_INTEGRATION_POINTS = _resolveObjectOption(cfg, "MATHML_TEXT_INTEGRATION_POINTS", DEFAULT_MATHML_TEXT_INTEGRATION_POINTS);
      HTML_INTEGRATION_POINTS = _resolveObjectOption(cfg, "HTML_INTEGRATION_POINTS", DEFAULT_HTML_INTEGRATION_POINTS);
      const customElementHandling = _resolveObjectOption(cfg, "CUSTOM_ELEMENT_HANDLING", DEFAULT_CUSTOM_ELEMENT_HANDLING);
      CUSTOM_ELEMENT_HANDLING = create(null);
      if (objectHasOwnProperty(customElementHandling, "tagNameCheck") && isRegexOrFunction(customElementHandling.tagNameCheck)) CUSTOM_ELEMENT_HANDLING.tagNameCheck = customElementHandling.tagNameCheck;
      if (objectHasOwnProperty(customElementHandling, "attributeNameCheck") && isRegexOrFunction(customElementHandling.attributeNameCheck)) CUSTOM_ELEMENT_HANDLING.attributeNameCheck = customElementHandling.attributeNameCheck;
      if (objectHasOwnProperty(customElementHandling, "allowCustomizedBuiltInElements") && typeof customElementHandling.allowCustomizedBuiltInElements === "boolean") CUSTOM_ELEMENT_HANDLING.allowCustomizedBuiltInElements = customElementHandling.allowCustomizedBuiltInElements;
      seal(CUSTOM_ELEMENT_HANDLING);
      if (SAFE_FOR_TEMPLATES) ALLOW_DATA_ATTR = false;
      if (RETURN_DOM_FRAGMENT) RETURN_DOM = true;
      if (USE_PROFILES) {
        if ((objectHasOwnProperty(cfg, "ALLOWED_TAGS") || objectHasOwnProperty(cfg, "ALLOWED_ATTR")) && typeof console !== "undefined" && typeof console.warn === "function") console.warn("DOMPurify: USE_PROFILES overrides ALLOWED_TAGS and ALLOWED_ATTR. Do not use these options together.");
        ALLOWED_TAGS = addToSet({}, text);
        ALLOWED_ATTR = create(null);
        if (USE_PROFILES.html === true) {
          addToSet(ALLOWED_TAGS, html$1);
          addToSet(ALLOWED_ATTR, html);
        }
        if (USE_PROFILES.svg === true) {
          addToSet(ALLOWED_TAGS, svg$1);
          addToSet(ALLOWED_ATTR, svg);
          addToSet(ALLOWED_ATTR, xml);
        }
        if (USE_PROFILES.svgFilters === true) {
          addToSet(ALLOWED_TAGS, svgFilters);
          addToSet(ALLOWED_ATTR, svg);
          addToSet(ALLOWED_ATTR, xml);
        }
        if (USE_PROFILES.mathMl === true) {
          addToSet(ALLOWED_TAGS, mathMl$1);
          addToSet(ALLOWED_ATTR, mathMl);
          addToSet(ALLOWED_ATTR, xml);
        }
      }
      extraTagCheck = null;
      extraAttrCheck = null;
      if (objectHasOwnProperty(cfg, "ADD_TAGS")) {
        if (typeof cfg.ADD_TAGS === "function") extraTagCheck = cfg.ADD_TAGS;
        else if (arrayIsArray(cfg.ADD_TAGS)) {
          if (ALLOWED_TAGS === DEFAULT_ALLOWED_TAGS) ALLOWED_TAGS = cloneSet(ALLOWED_TAGS);
          addToSet(ALLOWED_TAGS, cfg.ADD_TAGS, transformCaseFunc);
        }
      }
      if (objectHasOwnProperty(cfg, "ADD_ATTR")) {
        if (typeof cfg.ADD_ATTR === "function") extraAttrCheck = cfg.ADD_ATTR;
        else if (arrayIsArray(cfg.ADD_ATTR)) {
          if (ALLOWED_ATTR === DEFAULT_ALLOWED_ATTR) ALLOWED_ATTR = cloneSet(ALLOWED_ATTR);
          addToSet(ALLOWED_ATTR, cfg.ADD_ATTR, transformCaseFunc);
        }
      }
      if (objectHasOwnProperty(cfg, "ADD_FORBID_CONTENTS") && arrayIsArray(cfg.ADD_FORBID_CONTENTS)) {
        if (FORBID_CONTENTS === DEFAULT_FORBID_CONTENTS) FORBID_CONTENTS = cloneSet(FORBID_CONTENTS);
        addToSet(FORBID_CONTENTS, cfg.ADD_FORBID_CONTENTS, transformCaseFunc);
      }
      if (KEEP_CONTENT) ALLOWED_TAGS["#text"] = true;
      if (WHOLE_DOCUMENT) addToSet(ALLOWED_TAGS, [
        "html",
        "head",
        "body"
      ]);
      if (ALLOWED_TAGS.table) {
        ALLOWED_TAGS.tbody = true;
        delete FORBID_TAGS.tbody;
      }
      if (cfg.TRUSTED_TYPES_POLICY) {
        if (typeof cfg.TRUSTED_TYPES_POLICY.createHTML !== "function") throw typeErrorCreate('TRUSTED_TYPES_POLICY configuration option must provide a "createHTML" hook.');
        if (typeof cfg.TRUSTED_TYPES_POLICY.createScriptURL !== "function") throw typeErrorCreate('TRUSTED_TYPES_POLICY configuration option must provide a "createScriptURL" hook.');
        const previousTrustedTypesPolicy = trustedTypesPolicy;
        trustedTypesPolicy = cfg.TRUSTED_TYPES_POLICY;
        try {
          emptyHTML = _createTrustedHTML("");
        } catch (error) {
          trustedTypesPolicy = previousTrustedTypesPolicy;
          throw error;
        }
      } else if (cfg.TRUSTED_TYPES_POLICY === null) {
        trustedTypesPolicy = void 0;
        emptyHTML = "";
      } else {
        if (trustedTypesPolicy === void 0) trustedTypesPolicy = _getDefaultTrustedTypesPolicy();
        if (trustedTypesPolicy && typeof emptyHTML === "string") emptyHTML = _createTrustedHTML("");
      }
      CONFIG = freeze(cfg);
    };
    const ALL_SVG_TAGS = addToSet({}, [
      ...svg$1,
      ...svgFilters,
      ...svgDisallowed
    ]);
    const ALL_MATHML_TAGS = addToSet({}, [...mathMl$1, ...mathMlDisallowed]);
    const _checkSvgNamespace = function _checkSvgNamespace2(tagName, parentNamespace, parentTagName) {
      if (parentNamespace === HTML_NAMESPACE) return tagName === "svg";
      if (parentNamespace === MATHML_NAMESPACE) return tagName === "svg" && (parentTagName === "annotation-xml" || MATHML_TEXT_INTEGRATION_POINTS[parentTagName]);
      return Boolean(ALL_SVG_TAGS[tagName]);
    };
    const _checkMathMlNamespace = function _checkMathMlNamespace2(tagName, parentNamespace, parentTagName) {
      if (parentNamespace === HTML_NAMESPACE) return tagName === "math";
      if (parentNamespace === SVG_NAMESPACE) return tagName === "math" && HTML_INTEGRATION_POINTS[parentTagName];
      return Boolean(ALL_MATHML_TAGS[tagName]);
    };
    const _checkHtmlNamespace = function _checkHtmlNamespace2(tagName, parentNamespace, parentTagName) {
      if (parentNamespace === SVG_NAMESPACE && !HTML_INTEGRATION_POINTS[parentTagName]) return false;
      if (parentNamespace === MATHML_NAMESPACE && !MATHML_TEXT_INTEGRATION_POINTS[parentTagName]) return false;
      return !ALL_MATHML_TAGS[tagName] && (COMMON_SVG_AND_HTML_ELEMENTS[tagName] || !ALL_SVG_TAGS[tagName]);
    };
    const _checkValidNamespace = function _checkValidNamespace2(element) {
      const elementNamespace = _readNamespaceURI(element);
      const tagName = stringToLowerCase(_readNodeName(element));
      const parentNode = getParentNode(element);
      let parentNamespace = NAMESPACE;
      let parentTagName = "template";
      if (parentNode && _readNodeType(parentNode) === NODE_TYPE.element) {
        parentNamespace = _readNamespaceURI(parentNode);
        parentTagName = stringToLowerCase(_readNodeName(parentNode));
      }
      if (!ALLOWED_NAMESPACES[elementNamespace]) return false;
      if (elementNamespace === SVG_NAMESPACE) return _checkSvgNamespace(tagName, parentNamespace, parentTagName);
      if (elementNamespace === MATHML_NAMESPACE) return _checkMathMlNamespace(tagName, parentNamespace, parentTagName);
      if (elementNamespace === HTML_NAMESPACE) return _checkHtmlNamespace(tagName, parentNamespace, parentTagName);
      return PARSER_MEDIA_TYPE === "application/xhtml+xml";
    };
    const _forceRemove = function _forceRemove2(node) {
      arrayPush(DOMPurify.removed, { element: node });
      inPlaceTree.unmarkVisited(node);
      const parentNode = node ? getParentNode(node) : null;
      if (!parentNode) throw typeErrorCreate("a node selected for removal could not be detached from its tree and cannot be safely returned; refusing to sanitize in place");
      removeChild(parentNode, node);
    };
    const _stripAttributeNode = function _stripAttributeNode2(element, attribute, name) {
      try {
        removeAttributeNode(element, attribute);
      } catch (_) {
        try {
          element.removeAttribute(name);
        } catch (_2) {
        }
      }
    };
    const _removeAttribute = function _removeAttribute2(name, element, attr) {
      if (!attr) try {
        attr = element.getAttributeNode(name);
      } catch (_) {
        attr = null;
      }
      arrayPush(DOMPurify.removed, {
        attribute: attr || null,
        from: element
      });
      if (attr) _stripAttributeNode(element, attr, name);
      else try {
        element.removeAttribute(name);
      } catch (_) {
      }
      if (name === "is") {
        if (RETURN_DOM || RETURN_DOM_FRAGMENT) try {
          _forceRemove(element);
        } catch (_) {
        }
        else try {
          element.setAttribute(name, "");
        } catch (_) {
        }
      }
    };
    const _isPatchLinkageAttribute = function _isPatchLinkageAttribute2(lcName, lcTag) {
      if (!SAFE_FOR_XML) return false;
      if (lcName === "patchsrc") return true;
      return lcName === "for" && lcTag !== "label" && lcTag !== "output";
    };
    const inPlaceTree = createInPlaceSanitizer({
      getAttributes,
      getChildNodes,
      getParentNode,
      getShadowRoot,
      removeChild,
      MutationObserver: MutationObserver2,
      readNodeType: _readNodeType,
      readNodeName: _readNodeName,
      isDocumentFragment: (value) => _isDocumentFragment(value),
      stripAttributeNode: _stripAttributeNode,
      isPatchLinkageAttribute: _isPatchLinkageAttribute,
      transformCase: (name) => transformCaseFunc(name),
      isAllowedAttribute: (name) => Boolean(ALLOWED_ATTR[transformCaseFunc(name)]),
      isSafeForXml: () => SAFE_FOR_XML,
      getRemoved: () => DOMPurify.removed,
      createNodeIterator: (root) => _createNodeIterator(root),
      sanitizeNode(node, root) {
        _sanitizeNode(node, root);
      },
      runShadowNodeHooks(node) {
        _executeHooks(hooks.uponSanitizeShadowNode, node, null);
      }
    });
    const _removeForceBodyMarker = function _removeForceBodyMarker2(body) {
      const marker = getChildNodes(body)[0];
      if (marker && stringToLowerCase(_readNodeName(marker)) === "remove") _forceRemove(marker);
    };
    const _initDocument = function _initDocument2(dirty) {
      let doc = null;
      let leadingWhitespace = null;
      if (FORCE_BODY) dirty = "<remove></remove>" + dirty;
      else {
        const matches = stringMatch(dirty, LEADING_WHITESPACE);
        leadingWhitespace = matches && matches[0];
      }
      if (PARSER_MEDIA_TYPE === "application/xhtml+xml" && NAMESPACE === HTML_NAMESPACE) dirty = '<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body>' + dirty + "</body></html>";
      const dirtyPayload = trustedTypesPolicy ? _createTrustedHTML(dirty) : dirty;
      if (NAMESPACE === HTML_NAMESPACE) try {
        doc = new DOMParser().parseFromString(dirtyPayload, PARSER_MEDIA_TYPE);
      } catch (_) {
      }
      if (!doc || !doc.documentElement) {
        doc = implementation.createDocument(NAMESPACE, "template", null);
        try {
          doc.documentElement.innerHTML = dirtyPayload;
        } catch (_) {
        }
      }
      const body = doc.body || doc.documentElement;
      if (FORCE_BODY) _removeForceBodyMarker(body);
      if (dirty && leadingWhitespace) body.insertBefore(document2.createTextNode(leadingWhitespace), body.childNodes[0] || null);
      if (NAMESPACE === HTML_NAMESPACE) return getElementsByTagName.call(doc, WHOLE_DOCUMENT ? "html" : "body")[0];
      return WHOLE_DOCUMENT ? doc.documentElement : body;
    };
    const _createNodeIterator = function _createNodeIterator2(root) {
      let characterDataOnly = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : false;
      const doc = getOwnerDocument ? getOwnerDocument(root) : root.ownerDocument;
      return createNodeIterator.call(doc || root, root, (characterDataOnly ? 0 : NodeFilter.SHOW_ELEMENT) | NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_PROCESSING_INSTRUCTION | NodeFilter.SHOW_CDATA_SECTION, null);
    };
    const _stripTemplateExpressions = function _stripTemplateExpressions2(value) {
      value = stringReplace(value, MUSTACHE_EXPR$1, " ");
      value = stringReplace(value, ERB_EXPR$1, " ");
      value = stringReplace(value, TMPLIT_EXPR$1, " ");
      return value;
    };
    const _scrubTemplateExpressions2 = function _scrubTemplateExpressions(node) {
      var _node$querySelectorAl;
      _scrubOwnCharacterData(node);
      const templates = (_node$querySelectorAl = node.querySelectorAll) === null || _node$querySelectorAl === void 0 ? void 0 : _node$querySelectorAl.call(node, "template");
      if (templates) arrayForEach(templates, (tmpl) => {
        if (_isDocumentFragment(tmpl.content)) _scrubTemplateExpressions2(tmpl.content);
      });
    };
    const TABLE_STRUCTURE = "table,tbody,thead,tfoot,tr,colgroup";
    const TABLE_REORDERING_PARTS = "caption caption,caption col,caption colgroup,caption tbody,caption td,caption tfoot,caption th,caption thead,caption tr,td caption,td col,td colgroup,td tbody,td td,td tfoot,td th,td thead,td tr,th caption,th col,th colgroup,th tbody,th td,th tfoot,th th,th thead,th tr";
    const TABLE_CONTENT = addToSet({}, [
      "caption",
      "colgroup",
      "col",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "td",
      "th",
      "style",
      "script",
      "template"
    ]);
    const _fosterTableContent = function _fosterTableContent2(root) {
      var _root$querySelectorAl;
      if (PARSER_MEDIA_TYPE === "application/xhtml+xml") return;
      const structures = (_root$querySelectorAl = root.querySelectorAll) === null || _root$querySelectorAl === void 0 ? void 0 : _root$querySelectorAl.call(root, TABLE_STRUCTURE);
      if (!structures || structures.length === 0) return;
      arrayForEach(structures, (structure) => {
        arrayForEach(arraySlice(getChildNodes(structure)), (child) => {
          const nodeType = _readNodeType(child);
          if (!(nodeType === NODE_TYPE.text ? regExpTest(NON_WHITESPACE, child.data) : nodeType === NODE_TYPE.element && !TABLE_CONTENT[stringToLowerCase(_readNodeName(child))])) return;
          let table = structure;
          while (table && stringToLowerCase(_readNodeName(table)) !== "table") table = table === root ? null : getParentNode(table);
          const tableParent = table && table !== root ? getParentNode(table) : null;
          if (tableParent) try {
            tableParent.insertBefore(child, table);
          } catch (_) {
          }
        });
      });
    };
    const _tablePartReorders = function _tablePartReorders2(root) {
      var _root$querySelectorAl2;
      if (PARSER_MEDIA_TYPE === "application/xhtml+xml") return false;
      const parts = (_root$querySelectorAl2 = root.querySelectorAll) === null || _root$querySelectorAl2 === void 0 ? void 0 : _root$querySelectorAl2.call(root, TABLE_REORDERING_PARTS);
      if (!parts || parts.length === 0) return false;
      let reorders = false;
      arrayForEach(parts, (part) => {
        if (reorders) return;
        const parent = getParentNode(part);
        const nearest = parent && _readNodeType(parent) === NODE_TYPE.element ? closest(parent, "table,caption,td,th") : null;
        if (nearest && stringToLowerCase(_readNodeName(nearest)) !== "table") reorders = true;
      });
      return reorders;
    };
    const MARKER_TAIL_CHARS = "{}%$<";
    const MARKER_HEAD_CHARS = "{}%>";
    const _mayFormMarker = function _mayFormMarker2(trailing, leading) {
      return stringIndexOf(trailing, "{") !== -1 && stringIndexOf(leading, "{") !== -1 || stringIndexOf(trailing, "}") !== -1 && stringIndexOf(leading, "}") !== -1 || stringIndexOf(trailing, "$") !== -1 && stringIndexOf(leading, "{") !== -1 || stringIndexOf(trailing, "<") !== -1 && stringIndexOf(leading, "%") !== -1 || stringIndexOf(trailing, "%") !== -1 && stringIndexOf(leading, ">") !== -1;
    };
    const _scrubOwnCharacterData = function _scrubOwnCharacterData2(node) {
      _fosterTableContent(node);
      node.normalize();
      const walker = _createNodeIterator(node, true);
      let previousText = null;
      const trailingHalfNodes = [];
      let trailingChars = "";
      let leadingChars = "";
      let currentNode = walker.nextNode();
      while (currentNode) {
        let data = currentNode.data;
        if (regExpTest(NUL, data)) {
          data = stringReplace(data, NUL, "");
          currentNode.data = data;
        }
        if (regExpTest(TMPL_MARKER, data)) {
          data = _stripTemplateExpressions(data);
          currentNode.data = data;
        }
        if (data && _readNodeType(currentNode) === NODE_TYPE.text) {
          const first = data[0];
          const last = data.slice(-1);
          if (stringIndexOf(MARKER_TAIL_CHARS, last) !== -1) {
            trailingChars += last;
            arrayPush(trailingHalfNodes, currentNode);
          }
          if (stringIndexOf(MARKER_HEAD_CHARS, first) !== -1) leadingChars += first;
          if (previousText) {
            const tail = previousText.data;
            const boundary = tail[tail.length - 1] + data[0];
            if (regExpTest(TMPL_MARKER, boundary)) previousText.data = _stripTemplateExpressions(tail + data[0]);
          }
          previousText = currentNode;
        }
        currentNode = walker.nextNode();
      }
      if (_mayFormMarker(trailingChars, leadingChars) && _tablePartReorders(node)) arrayForEach(trailingHalfNodes, (textNode) => {
        textNode.data = stringReplace(textNode.data, TMPL_MARKER_TRAILING, "");
      });
    };
    const _isClobbered = function _isClobbered2(element) {
      const realTagName = getNodeName ? getNodeName(element) : null;
      if (typeof realTagName !== "string") return false;
      if (transformCaseFunc(realTagName) !== "form") return false;
      return typeof element.nodeName !== "string" || typeof element.textContent !== "string" || typeof element.removeChild !== "function" || element.attributes !== getAttributes(element) || typeof element.removeAttribute !== "function" || typeof element.removeAttributeNode !== "function" || typeof element.getAttributeNode !== "function" || typeof element.setAttribute !== "function" || typeof element.namespaceURI !== "string" || typeof element.insertBefore !== "function" || typeof element.hasChildNodes !== "function" || element.nodeType !== getNodeType(element) || element.childNodes !== getChildNodes(element);
    };
    const _nodeTypeOf = function _nodeTypeOf2(value) {
      if (!getNodeType || typeof value !== "object" || value === null) return null;
      try {
        const nodeType = getNodeType(value);
        return typeof nodeType === "number" ? nodeType : null;
      } catch (_) {
        return null;
      }
    };
    const _isDocumentFragment = function _isDocumentFragment2(value) {
      return _nodeTypeOf(value) === NODE_TYPE.documentFragment;
    };
    const _isNode = function _isNode2(value) {
      return _nodeTypeOf(value) !== null;
    };
    function _executeHooks(hooks2, currentNode, data) {
      if (hooks2.length === 0) return;
      arrayForEach(hooks2, (hook) => {
        hook.call(DOMPurify, currentNode, data, CONFIG);
      });
    }
    const _isMalformedElement = function _isMalformedElement2(currentNode, tagName) {
      const isVoid = Boolean(VOID_ELEMENTS[tagName]);
      const literal = Boolean(LITERAL_TEXT_ELEMENTS[tagName]);
      if (!isVoid && !literal && !ESCAPABLE_TEXT_ELEMENTS[tagName]) return false;
      if (_readNamespaceURI(currentNode) !== HTML_NAMESPACE) return false;
      if (isVoid) return currentNode.hasChildNodes();
      if (_isNode(currentNode.firstElementChild)) return true;
      return literal && typeof currentNode.textContent === "string" && regExpTest(ELEMENT_MARKUP_PROBE, currentNode.textContent);
    };
    const _isUnsafeNode = function _isUnsafeNode2(currentNode, tagName, nodeType, root) {
      if (SAFE_FOR_XML && nodeType === NODE_TYPE.element && !(tagName === "body" && getParentNode(currentNode) === root) && currentNode.hasChildNodes() && !_isNode(currentNode.firstElementChild) && regExpTest(ELEMENT_MARKUP_PROBE, currentNode.textContent) && regExpTest(ELEMENT_MARKUP_PROBE, currentNode.innerHTML)) return true;
      if (SAFE_FOR_XML && nodeType === NODE_TYPE.element && _isMalformedElement(currentNode, tagName)) return true;
      if (nodeType === NODE_TYPE.processingInstruction) return true;
      if (SAFE_FOR_XML && nodeType === NODE_TYPE.comment && regExpTest(COMMENT_UNSAFE, currentNode.data)) return true;
      return false;
    };
    const _matchesNameCheck = function _matchesNameCheck2(check, name) {
      if (check instanceof RegExp) return regExpTest(check, name);
      if (check instanceof Function) {
        for (var _len = arguments.length, args = new Array(_len > 2 ? _len - 2 : 0), _key = 2; _key < _len; _key++) args[_key - 2] = arguments[_key];
        return Boolean(check(name, ...args));
      }
      return false;
    };
    const _sanitizeDisallowedNode = function _sanitizeDisallowedNode2(currentNode, tagName, root) {
      if (!FORBID_TAGS[tagName] && _isBasicCustomElement(tagName) && _matchesNameCheck(CUSTOM_ELEMENT_HANDLING.tagNameCheck, tagName)) return false;
      if (KEEP_CONTENT && !FORBID_CONTENTS[tagName] && !FORBID_CONTENTS[stringToLowerCase(tagName)]) {
        const parentNode = getParentNode(currentNode);
        const childNodes = getChildNodes(currentNode);
        if (childNodes && parentNode && currentNode !== root) {
          const childCount = childNodes.length;
          for (let i = childCount - 1; i >= 0; --i) parentNode.insertBefore(childNodes[i], getNextSibling(currentNode));
        }
      }
      _forceRemove(currentNode);
      return true;
    };
    const _forkSharedAllowlist = function _forkSharedAllowlist2(hookList, set, defaultSet, setConfigSet) {
      if (hookList.length === 0) return set;
      return set === defaultSet || set === setConfigSet ? cloneSet(set) : set;
    };
    const _handleHookDetachedNode = function _handleHookDetachedNode2(currentNode, root) {
      if (currentNode === root || getParentNode(currentNode) !== null) return false;
      if (IN_PLACE) inPlaceTree.neutralizeSubtree(currentNode);
      inPlaceTree.unmarkVisited(currentNode);
      return true;
    };
    const _sanitizeElements = function _sanitizeElements2(currentNode, root) {
      inPlaceTree.markVisited(currentNode);
      _executeHooks(hooks.beforeSanitizeElements, currentNode, null);
      if (_handleHookDetachedNode(currentNode, root)) return true;
      if (_isClobbered(currentNode)) {
        _forceRemove(currentNode);
        return true;
      }
      const tagName = transformCaseFunc(_readNodeName(currentNode));
      const nodeType = _readNodeType(currentNode);
      ALLOWED_TAGS = _forkSharedAllowlist(hooks.uponSanitizeElement, ALLOWED_TAGS, DEFAULT_ALLOWED_TAGS, SET_CONFIG_ALLOWED_TAGS);
      _executeHooks(hooks.uponSanitizeElement, currentNode, {
        tagName,
        allowedTags: ALLOWED_TAGS
      });
      if (_handleHookDetachedNode(currentNode, root)) return true;
      if (_isUnsafeNode(currentNode, tagName, nodeType, root)) {
        _forceRemove(currentNode);
        return true;
      }
      if ((FORBID_TAGS[tagName] || !ALLOWED_TAGS[tagName] && !(extraTagCheck && extraTagCheck(tagName))) && _sanitizeDisallowedNode(currentNode, tagName, root)) return true;
      if (nodeType === NODE_TYPE.element && !_checkValidNamespace(currentNode)) {
        _forceRemove(currentNode);
        return true;
      }
      if ((tagName === "noscript" || tagName === "noembed" || tagName === "noframes") && regExpTest(FALLBACK_TAG_CLOSE, currentNode.innerHTML)) {
        _forceRemove(currentNode);
        return true;
      }
      if (SAFE_FOR_TEMPLATES && nodeType === NODE_TYPE.text) {
        const text2 = currentNode.textContent;
        const content = _stripTemplateExpressions(text2);
        if (text2 !== content) {
          arrayPush(DOMPurify.removed, { element: currentNode.cloneNode() });
          currentNode.textContent = content;
        }
      }
      _executeHooks(hooks.afterSanitizeElements, currentNode, null);
      return _handleHookDetachedNode(currentNode, root);
    };
    const _isValidAttribute = function _isValidAttribute2(lcTag, lcName, value) {
      if (FORBID_ATTR[lcName]) return false;
      if (_isPatchLinkageAttribute(lcName, lcTag)) return false;
      if (SANITIZE_DOM && (lcName === "id" || lcName === "name") && (value in document2 || value in formElement)) return false;
      if (ALLOW_DATA_ATTR && regExpTest(DATA_ATTR$1, lcName)) return true;
      if (ALLOW_ARIA_ATTR && regExpTest(ARIA_ATTR$1, lcName)) return true;
      if (!(ALLOWED_ATTR[lcName] || extraAttrCheck && extraAttrCheck(lcName, lcTag))) return _isBasicCustomElement(lcTag) && _matchesNameCheck(CUSTOM_ELEMENT_HANDLING.tagNameCheck, lcTag) && _matchesNameCheck(CUSTOM_ELEMENT_HANDLING.attributeNameCheck, lcName, lcTag) || lcName === "is" && CUSTOM_ELEMENT_HANDLING.allowCustomizedBuiltInElements && _matchesNameCheck(CUSTOM_ELEMENT_HANDLING.tagNameCheck, value);
      if (URI_SAFE_ATTRIBUTES[lcName]) return true;
      const compactValue = stringReplace(value, ATTR_WHITESPACE$1, "");
      if (regExpTest(IS_ALLOWED_URI$1, compactValue)) return true;
      if ((lcName === "src" || lcName === "xlink:href" || lcName === "href") && lcTag !== "script" && stringIndexOf(value, "data:") === 0 && DATA_URI_TAGS[lcTag]) return true;
      if (ALLOW_UNKNOWN_PROTOCOLS && !regExpTest(IS_SCRIPT_OR_DATA$1, compactValue)) return true;
      return !value;
    };
    const RESERVED_CUSTOM_ELEMENT_NAMES = addToSet({}, [
      "annotation-xml",
      "color-profile",
      "font-face",
      "font-face-format",
      "font-face-name",
      "font-face-src",
      "font-face-uri",
      "missing-glyph"
    ]);
    const _isBasicCustomElement = function _isBasicCustomElement2(tagName) {
      return !RESERVED_CUSTOM_ELEMENT_NAMES[stringToLowerCase(tagName)] && regExpTest(CUSTOM_ELEMENT$1, tagName);
    };
    const _applyTrustedTypesToAttribute = function _applyTrustedTypesToAttribute2(lcTag, lcName, namespaceURI, value) {
      if (trustedTypesPolicy && typeof trustedTypes === "object" && typeof trustedTypes.getAttributeType === "function" && !namespaceURI) switch (trustedTypes.getAttributeType(lcTag, lcName)) {
        case "TrustedHTML":
          return _createTrustedHTML(value);
        case "TrustedScriptURL":
          return _createTrustedScriptURL(value);
      }
      return value;
    };
    const _setAttributeValue = function _setAttributeValue2(currentNode, name, namespaceURI, value) {
      try {
        if (namespaceURI) currentNode.setAttributeNS(namespaceURI, name, value);
        else currentNode.setAttribute(name, value);
        if (_isClobbered(currentNode)) {
          _forceRemove(currentNode);
          return false;
        }
        return true;
      } catch (_) {
        _removeAttribute(name, currentNode);
        return false;
      }
    };
    const _isUnsafeAttributeValue = function _isUnsafeAttributeValue2(name, value) {
      if (SAFE_FOR_XML && regExpTest(ATTR_VALUE_BREAKOUT, value)) return true;
      return stringToLowerCase(name) === "attributename" && stringIndexOf(value, "href") !== -1;
    };
    const _sanitizeAttributes = function _sanitizeAttributes2(currentNode, root) {
      _executeHooks(hooks.beforeSanitizeAttributes, currentNode, null);
      if (_handleHookDetachedNode(currentNode, root)) return;
      const attributes = _readAttributes(currentNode);
      if (!attributes || _isClobbered(currentNode)) return;
      ALLOWED_ATTR = _forkSharedAllowlist(hooks.uponSanitizeAttribute, ALLOWED_ATTR, DEFAULT_ALLOWED_ATTR, SET_CONFIG_ALLOWED_ATTR);
      const hookEvent = {
        attrName: "",
        attrValue: "",
        keepAttr: true,
        allowedAttributes: ALLOWED_ATTR,
        forceKeepAttr: void 0
      };
      let l = attributes.length;
      const lcTag = transformCaseFunc(_readNodeName(currentNode));
      while (l--) {
        const attr = attributes[l];
        if (!attr) continue;
        const name = attr.name, namespaceURI = attr.namespaceURI, attrValue = attr.value;
        const lcName = transformCaseFunc(name);
        const initValue = attrValue;
        let value = name === "value" ? initValue : stringTrim(initValue);
        let recreatedNamedProp = false;
        hookEvent.attrName = lcName;
        hookEvent.attrValue = value;
        hookEvent.keepAttr = true;
        hookEvent.forceKeepAttr = void 0;
        _executeHooks(hooks.uponSanitizeAttribute, currentNode, hookEvent);
        value = hookEvent.attrValue;
        if (SANITIZE_NAMED_PROPS && (lcName === "id" || lcName === "name") && stringIndexOf(value, SANITIZE_NAMED_PROPS_PREFIX) !== 0) {
          _removeAttribute(name, currentNode, attr);
          value = SANITIZE_NAMED_PROPS_PREFIX + value;
          recreatedNamedProp = true;
        }
        if (_isUnsafeAttributeValue(name, value)) {
          _removeAttribute(name, currentNode, attr);
          continue;
        }
        if (hookEvent.forceKeepAttr) continue;
        if (!hookEvent.keepAttr) {
          _removeAttribute(name, currentNode, attr);
          continue;
        }
        if (!ALLOW_SELF_CLOSE_IN_ATTR && regExpTest(SELF_CLOSING_TAG, value)) {
          _removeAttribute(name, currentNode, attr);
          continue;
        }
        if (SAFE_FOR_TEMPLATES) value = _stripTemplateExpressions(value);
        if (!_isValidAttribute(lcTag, lcName, value)) {
          _removeAttribute(name, currentNode, attr);
          continue;
        }
        value = _applyTrustedTypesToAttribute(lcTag, lcName, namespaceURI, value);
        if (value !== initValue) {
          if (_setAttributeValue(currentNode, name, namespaceURI, value) && recreatedNamedProp) arrayPop(DOMPurify.removed);
        }
      }
      _executeHooks(hooks.afterSanitizeAttributes, currentNode, null);
      _handleHookDetachedNode(currentNode, root);
    };
    const _sanitizeNode = function _sanitizeNode2(node, root) {
      _sanitizeElements(node, root);
      _sanitizeAttributes(node, root);
      if (_isDocumentFragment(node.content)) _sanitizeShadowDOM2(node.content);
    };
    const _sanitizeMirrorCopies = function _sanitizeMirrorCopies2(root) {
      var _root$querySelectorAl3;
      if (!ALLOWED_TAGS.selectedcontent && !extraTagCheck) return;
      const mirrors = (_root$querySelectorAl3 = root.querySelectorAll) === null || _root$querySelectorAl3 === void 0 ? void 0 : _root$querySelectorAl3.call(root, "selectedcontent");
      if (!mirrors || mirrors.length === 0) return;
      arrayForEach(arraySlice(mirrors), (mirror) => {
        const iterator = _createNodeIterator(mirror);
        let node = iterator.nextNode();
        while (node = iterator.nextNode()) _sanitizeNode(node, mirror);
      });
    };
    const _isSanitizedShadowRoot = function _isSanitizedShadowRoot2(shadowRoot) {
      return SANITIZED_SHADOW_ROOTS !== null && setHas(SANITIZED_SHADOW_ROOTS, shadowRoot);
    };
    const _sanitizeShadowDOM2 = function _sanitizeShadowDOM(fragment) {
      if (SANITIZED_SHADOW_ROOTS) setAdd(SANITIZED_SHADOW_ROOTS, fragment);
      let shadowNode = null;
      const shadowIterator = _createNodeIterator(fragment);
      _executeHooks(hooks.beforeSanitizeShadowDOM, fragment, null);
      while (shadowNode = shadowIterator.nextNode()) {
        _executeHooks(hooks.uponSanitizeShadowNode, shadowNode, null);
        _sanitizeNode(shadowNode, fragment);
        if (_readNodeType(shadowNode) === NODE_TYPE.element) {
          const innerSr = getShadowRoot(shadowNode);
          if (_isDocumentFragment(innerSr) && !_isSanitizedShadowRoot(innerSr)) {
            _sanitizeAttachedShadowRoots(innerSr);
            _sanitizeShadowDOM2(innerSr);
          }
        }
      }
      _sanitizeMirrorCopies(fragment);
      if (SAFE_FOR_TEMPLATES) _scrubOwnCharacterData(fragment);
      _executeHooks(hooks.afterSanitizeShadowDOM, fragment, null);
    };
    const _sanitizeAttachedShadowRoots = function _sanitizeAttachedShadowRoots2(root) {
      const stack = [{
        node: root,
        shadow: null
      }];
      while (stack.length > 0) {
        const item = stack.pop();
        if (item.shadow) {
          if (!_isSanitizedShadowRoot(item.shadow)) _sanitizeShadowDOM2(item.shadow);
          continue;
        }
        const node = item.node;
        const isElement = _readNodeType(node) === NODE_TYPE.element;
        const childNodes = getChildNodes(node);
        if (childNodes) for (let i = childNodes.length - 1; i >= 0; --i) stack.push({
          node: childNodes[i],
          shadow: null
        });
        if (isElement) {
          const rootName = getNodeName ? getNodeName(node) : null;
          if (typeof rootName === "string" && transformCaseFunc(rootName) === "template") {
            const content = node.content;
            if (_isDocumentFragment(content)) stack.push({
              node: content,
              shadow: null
            });
          }
        }
        if (isElement) {
          const sr = getShadowRoot(node);
          if (_isDocumentFragment(sr)) stack.push({
            node: null,
            shadow: sr
          }, {
            node: sr,
            shadow: null
          });
        }
      }
    };
    const _sanitize = function _sanitize2(dirty) {
      let cfg = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : {};
      let body = null;
      let importedNode = null;
      let currentNode = null;
      let returnNode = null;
      if (!dirty) dirty = "";
      if (typeof dirty !== "string" && !_isNode(dirty)) {
        dirty = stringifyValue(dirty);
        if (typeof dirty !== "string") throw typeErrorCreate("dirty is not a string, aborting");
      }
      if (!DOMPurify.isSupported) return dirty;
      if (SET_CONFIG) {
        ALLOWED_TAGS = SET_CONFIG_ALLOWED_TAGS;
        ALLOWED_ATTR = SET_CONFIG_ALLOWED_ATTR;
      } else _parseConfig(cfg);
      ACTIVE_CONFIG = CONFIG;
      DOMPurify.removed = [];
      const inPlace = IN_PLACE && typeof dirty !== "string" && _isNode(dirty);
      let inPlaceNodes = [];
      const outerTracking = inPlaceTree.saveTracking();
      SANITIZED_SHADOW_ROOTS = _isNode(dirty) ? setCreate() : null;
      if (inPlace) {
        inPlaceTree.neutralizePatchLinkage(dirty);
        inPlaceNodes = inPlaceTree.collectLiveNodes(dirty);
        const nn = _readNodeName(dirty);
        if (typeof nn === "string") {
          const tagName = transformCaseFunc(nn);
          if (!ALLOWED_TAGS[tagName] || FORBID_TAGS[tagName]) {
            inPlaceTree.failClosed(dirty, inPlaceNodes);
            throw typeErrorCreate("root node is forbidden and cannot be sanitized in-place");
          }
        }
        if (_isClobbered(dirty)) {
          inPlaceTree.failClosed(dirty, inPlaceNodes);
          throw typeErrorCreate("root node is clobbered and cannot be sanitized in-place");
        }
        inPlaceTree.startTracking();
      } else if (_isNode(dirty)) {
        body = _initDocument("<!---->");
        const scratchDocument = body.ownerDocument;
        importedNode = scratchDocument.importNode(dirty, true);
        const isHtmlElement = importedNode.nodeType === NODE_TYPE.element && _readNamespaceURI(importedNode) === HTML_NAMESPACE;
        if (isHtmlElement && scratchDocument.body && importedNode.nodeName === "BODY") {
          scratchDocument.documentElement.replaceChild(importedNode, scratchDocument.body);
          body = importedNode;
        } else if (isHtmlElement && importedNode.nodeName === "HTML") {
          scratchDocument.replaceChild(importedNode, scratchDocument.documentElement);
          body = importedNode;
        } else body.appendChild(importedNode);
        _sanitizeAttachedShadowRoots(body);
      } else {
        if (!RETURN_DOM && !SAFE_FOR_TEMPLATES && !WHOLE_DOCUMENT && dirty.indexOf("<") === -1) return _signOutput(dirty);
        body = _initDocument(dirty);
        if (!body) return RETURN_DOM ? null : RETURN_TRUSTED_TYPE ? emptyHTML : "";
      }
      const walkRoot = inPlace ? dirty : body;
      let mirrorObserver = null;
      try {
        if (inPlace) {
          mirrorObserver = inPlaceTree.observeMirrorTargets(inPlaceNodes);
          _sanitizeAttachedShadowRoots(dirty);
        }
        const nodeIterator = _createNodeIterator(walkRoot);
        while (currentNode = nodeIterator.nextNode()) _sanitizeNode(currentNode, walkRoot);
        if (inPlace) inPlaceTree.sanitizeUnvisitedNodes(dirty, inPlaceNodes);
        else _sanitizeMirrorCopies(body);
      } catch (error) {
        if (inPlace) inPlaceTree.failClosed(dirty, inPlaceNodes);
        throw error;
      } finally {
        if (mirrorObserver) inPlaceTree.neutralizeMirrorCopies(mirrorObserver);
        inPlaceTree.restoreTracking(outerTracking);
      }
      if (inPlace) {
        if (inPlaceTree.neutralizeDiscarded(dirty, inPlaceNodes)) throw typeErrorCreate("a node selected for removal could not be safely returned; refusing to sanitize in place");
        if (SAFE_FOR_TEMPLATES) _scrubTemplateExpressions2(dirty);
        return dirty;
      }
      if (RETURN_DOM) {
        if (SAFE_FOR_TEMPLATES) _scrubTemplateExpressions2(body);
        if (RETURN_DOM_FRAGMENT) {
          returnNode = createDocumentFragment.call(body.ownerDocument);
          while (body.firstChild) returnNode.appendChild(body.firstChild);
        } else returnNode = body;
        if (ALLOWED_ATTR.shadowroot || ALLOWED_ATTR.shadowrootmode) returnNode = importNode.call(originalDocument, returnNode, true);
        return returnNode;
      }
      if (SAFE_FOR_TEMPLATES) _scrubOwnCharacterData(body);
      let serializedHTML = WHOLE_DOCUMENT ? body.outerHTML : body.innerHTML;
      if (WHOLE_DOCUMENT && ALLOWED_TAGS["!doctype"] && body.ownerDocument && body.ownerDocument.doctype && body.ownerDocument.doctype.name && regExpTest(DOCTYPE_NAME, body.ownerDocument.doctype.name)) serializedHTML = "<!DOCTYPE " + body.ownerDocument.doctype.name + ">\n" + serializedHTML;
      return _signOutput(serializedHTML);
    };
    DOMPurify.sanitize = function(dirty) {
      let cfg = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : {};
      const outerConfig = ACTIVE_CONFIG;
      const outerTags = ALLOWED_TAGS;
      const outerAttr = ALLOWED_ATTR;
      const outerRemoved = DOMPurify.removed;
      const outerShadowRoots = SANITIZED_SHADOW_ROOTS;
      ACTIVE_CONFIG = null;
      try {
        return _sanitize(dirty, cfg);
      } finally {
        ACTIVE_CONFIG = outerConfig;
        SANITIZED_SHADOW_ROOTS = outerShadowRoots;
        if (outerConfig) {
          if (!SET_CONFIG) _parseConfig(outerConfig);
          ALLOWED_TAGS = outerTags;
          ALLOWED_ATTR = outerAttr;
          DOMPurify.removed = outerRemoved;
        }
      }
    };
    DOMPurify.setConfig = function() {
      let cfg = arguments.length > 0 && arguments[0] !== void 0 ? arguments[0] : {};
      _parseConfig(cfg);
      SET_CONFIG = true;
      SET_CONFIG_ALLOWED_TAGS = ALLOWED_TAGS;
      SET_CONFIG_ALLOWED_ATTR = ALLOWED_ATTR;
    };
    DOMPurify.clearConfig = function() {
      CONFIG = null;
      SET_CONFIG = false;
      SET_CONFIG_ALLOWED_TAGS = null;
      SET_CONFIG_ALLOWED_ATTR = null;
      trustedTypesPolicy = defaultTrustedTypesPolicy;
      emptyHTML = "";
    };
    DOMPurify.isValidAttribute = function(tag, attr, value) {
      if (!CONFIG) _parseConfig({});
      const lcTag = transformCaseFunc(tag);
      const lcName = transformCaseFunc(attr);
      if (typeof value === "string" && (_isUnsafeAttributeValue(attr, value) || !ALLOW_SELF_CLOSE_IN_ATTR && regExpTest(SELF_CLOSING_TAG, value))) return false;
      return _isValidAttribute(lcTag, lcName, value);
    };
    DOMPurify.addHook = function(entryPoint, hookFunction) {
      if (typeof hookFunction !== "function") return;
      if (!objectHasOwnProperty(hooks, entryPoint)) return;
      arrayPush(hooks[entryPoint], hookFunction);
    };
    DOMPurify.removeHook = function(entryPoint, hookFunction) {
      if (!objectHasOwnProperty(hooks, entryPoint)) return;
      if (hookFunction !== void 0) {
        const index = arrayLastIndexOf(hooks[entryPoint], hookFunction);
        return index === -1 ? void 0 : arraySplice(hooks[entryPoint], index, 1)[0];
      }
      return arrayPop(hooks[entryPoint]);
    };
    DOMPurify.removeHooks = function(entryPoint) {
      if (!objectHasOwnProperty(hooks, entryPoint)) return;
      hooks[entryPoint] = [];
    };
    DOMPurify.removeAllHooks = function() {
      hooks = _createHooksMap();
    };
    return DOMPurify;
  }
  var purify_default = createDOMPurify();

  // src/shared/html-safety.ts
  var EMAIL_ALLOWED_TAGS = [
    "p",
    "br",
    "div",
    "span",
    "blockquote",
    "pre",
    "code",
    "ul",
    "ol",
    "li",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "td",
    "th",
    "hr",
    "a",
    "small",
    "sub",
    "sup",
    "del",
    "ins",
    "center"
  ];
  var EMAIL_ALLOWED_ATTR = [
    "href",
    "title",
    "colspan",
    "rowspan",
    "dir",
    "lang",
    "align",
    "data-link",
    "rel"
  ];
  var EMAIL_FORBID_TAGS = [
    "script",
    "style",
    "link",
    "meta",
    "base",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "optgroup",
    "img",
    "picture",
    "source",
    "video",
    "audio",
    "track",
    "canvas",
    "svg",
    "math",
    "template",
    "noscript",
    "portal",
    "dialog",
    "marquee",
    "bgsound"
  ];
  var EMAIL_FORBID_ATTR = [
    "style",
    "src",
    "srcset",
    "action",
    "formaction",
    "background",
    "ping",
    "poster",
    "xlink:href",
    "xmlns",
    "id",
    "class",
    "name",
    "target",
    "onerror",
    "onload",
    "onclick"
  ];
  var purifierCache = /* @__PURE__ */ new WeakMap();
  function getPurifier(win) {
    const key = win;
    let purifier = purifierCache.get(key);
    if (!purifier) {
      const factory = purify_default;
      purifier = factory(win);
      purifierCache.set(key, purifier);
    }
    return purifier;
  }
  function emailPurifyConfig() {
    return {
      ALLOWED_TAGS: EMAIL_ALLOWED_TAGS,
      ALLOWED_ATTR: EMAIL_ALLOWED_ATTR,
      FORBID_TAGS: EMAIL_FORBID_TAGS,
      FORBID_ATTR: EMAIL_FORBID_ATTR,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      // Note: DOMPurify applies ALLOWED_URI_REGEXP to every attribute and would
      // strip benign attributes such as colspan. DOMPurify's default protocol
      // stripping removes script/data URLs, and link destinations are checked
      // explicitly against SAFE_LINK_SCHEME below before becoming data-link.
      KEEP_CONTENT: true
    };
  }
  var PLACEHOLDER_SELECTOR = "img,picture,video,audio,object,embed,canvas,svg,iframe,frame";
  function replaceMediaWithPlaceholders(container, doc) {
    const nodes = Array.from(container.querySelectorAll(PLACEHOLDER_SELECTOR));
    for (const node of nodes) {
      const tag = node.tagName.toLowerCase();
      const placeholder = doc.createElement("span");
      placeholder.textContent = tag === "img" || tag === "picture" ? "[image]" : "[embedded content]";
      node.replaceWith(placeholder);
    }
  }
  function sanitizeHtmlAtCapture(html2, win = window) {
    const doc = win.document;
    const template = doc.createElement("template");
    template.innerHTML = html2;
    replaceMediaWithPlaceholders(template.content, doc);
    return getPurifier(win).sanitize(template.innerHTML, emailPurifyConfig());
  }

  // src/vault/encoding.ts
  function utf8ByteLength(text2) {
    return new TextEncoder().encode(text2).length;
  }
  function truncateUtf8(text2, maxBytes) {
    if (maxBytes <= 0) return { text: "", truncated: text2.length > 0 };
    if (text2.length * 3 <= maxBytes) return { text: text2, truncated: false };
    const { read } = new TextEncoder().encodeInto(text2, new Uint8Array(maxBytes));
    return read >= text2.length ? { text: text2, truncated: false } : { text: text2.slice(0, read), truncated: true };
  }

  // src/capture/dates.ts
  var MONTHS = {
    jan: 0,
    january: 0,
    feb: 1,
    february: 1,
    mar: 2,
    march: 2,
    apr: 3,
    april: 3,
    may: 4,
    jun: 5,
    june: 5,
    jul: 6,
    july: 6,
    aug: 7,
    august: 7,
    sep: 8,
    sept: 8,
    september: 8,
    oct: 9,
    october: 9,
    nov: 10,
    november: 10,
    dec: 11,
    december: 11
  };
  var MAX_SANE_DATE_MS = 864e13;
  function validDate(date) {
    const ms = date.getTime();
    if (!Number.isFinite(ms) || Math.abs(ms) > MAX_SANE_DATE_MS) return null;
    return date;
  }
  function parseCalendarDate(monthName, day, year, hour = 0, minute = 0, second = 0, meridiem) {
    const month = MONTHS[monthName.toLowerCase()];
    if (month === void 0) return null;
    let h = hour;
    if (meridiem) {
      const upper = meridiem.toUpperCase();
      if (h < 1 || h > 12) return null;
      if (upper === "PM" && h !== 12) h += 12;
      if (upper === "AM" && h === 12) h = 0;
    }
    if (h < 0 || h > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
    const date = new Date(year, month, day, h, minute, second, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
      return null;
    }
    return validDate(date);
  }
  function parseEnglishLongDate(text2) {
    const stripped = text2.replace(/^[A-Za-z]{3,9},\s*/, "").trim();
    const match = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(
      stripped
    );
    if (!match) return null;
    return parseCalendarDate(
      match[1],
      Number(match[2]),
      Number(match[3]),
      match[4] ? Number(match[4]) : 0,
      match[5] ? Number(match[5]) : 0,
      match[6] ? Number(match[6]) : 0,
      match[7]
    );
  }
  var localeCache = /* @__PURE__ */ new Map();
  function localeDates(locale) {
    const cached = localeCache.get(locale);
    if (cached !== void 0) return cached;
    let result = null;
    try {
      const format = (options) => new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", numberingSystem: "latn" });
      const months = [];
      for (let month = 0; month < 12; month++) {
        const date = new Date(2026, month, 15);
        for (const style of ["long", "short"]) {
          for (const options of [{ month: style }, { month: style, day: "numeric" }]) {
            const part = format(options).formatToParts(date).find((p) => p.type === "month");
            const name = part?.value.toLowerCase().replace(/\.$/, "") ?? "";
            if (name && !/^\d+$/.test(name)) months.push({ name, month });
          }
        }
      }
      const period = (hour) => format({ hour: "numeric", hour12: true }).formatToParts(new Date(2026, 0, 1, hour)).find((p) => p.type === "dayPeriod")?.value.toLowerCase() ?? "";
      result = {
        months,
        order: format({ year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(2026, 0, 1)).map((p) => p.type).filter((type) => type !== "literal"),
        am: period(9),
        pm: period(15)
      };
    } catch {
    }
    localeCache.set(locale, result);
    return result;
  }
  function asciiDigits(text2) {
    return text2.replace(new RegExp("\\p{Nd}", "gu"), (digit) => {
      let code = digit.codePointAt(0);
      let value = 0;
      while (value < 9 && new RegExp("\\p{Nd}", "u").test(String.fromCodePoint(code - 1))) {
        code -= 1;
        value += 1;
      }
      return String(value);
    });
  }
  function parseLocalizedDate(raw, now, locale) {
    const names = localeDates(locale);
    if (!names) return null;
    let text2 = asciiDigits(raw).toLowerCase();
    const today = new Date(now);
    let hour = 0;
    let minute = 0;
    const time = /(\d{1,2})[:.](\d{2})(?::\d{2})?(?![\d.])/g;
    const timeMatch = [...text2.matchAll(time)].filter((m) => !/[\d][./-]$/.test(text2.slice(0, m.index))).pop();
    if (timeMatch) {
      hour = Number(timeMatch[1]);
      minute = Number(timeMatch[2]);
      if (hour > 23 || minute > 59) return null;
      const isPm = /\bp\.?\s?m\b/.test(text2) || names.pm !== "" && text2.includes(names.pm);
      const isAm = /\ba\.?\s?m\b/.test(text2) || names.am !== "" && text2.includes(names.am);
      if (isPm && !isAm && hour < 12) hour += 12;
      if (isAm && !isPm && hour === 12) hour = 0;
      text2 = `${text2.slice(0, timeMatch.index)} ${text2.slice(timeMatch.index + timeMatch[0].length)}`;
    }
    let year;
    let month;
    let day;
    const cjk = /(?:(\d{4})\s*[年년]\s*)?(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]/.exec(text2);
    if (cjk) {
      year = cjk[1] ? Number(cjk[1]) : void 0;
      month = Number(cjk[2]) - 1;
      day = Number(cjk[3]);
    } else {
      let named;
      for (const { name, month: index } of names.months) {
        const at = text2.lastIndexOf(name);
        if (at < 0 || named && at <= named.at) continue;
        if (new RegExp("\\p{L}", "u").test(text2[at - 1] ?? "") || new RegExp("\\p{L}", "u").test(text2[at + name.length] ?? "")) continue;
        named = { month: index, at };
      }
      const numbers = text2.match(/\d+/g) ?? [];
      if (named) {
        month = named.month;
        year = numbers.filter((n) => n.length === 4).map(Number)[0];
        const days = numbers.filter((n) => n.length <= 2);
        if (days.length !== 1) return null;
        day = Number(days[0]);
      } else if (numbers.length === 3) {
        const order = numbers[0].length === 4 ? ["year", "month", "day"] : names.order;
        const field = (type) => Number(numbers[order.indexOf(type)]);
        year = field("year");
        if (year < 100) year += 2e3;
        month = field("month") - 1;
        day = field("day");
      } else if (numbers.length === 0 && timeMatch && !new RegExp("\\p{L}{3,}", "u").test(text2)) {
        const date = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute);
        if (date.getTime() > now + 10 * 60 * 1e3) date.setDate(date.getDate() - 1);
        return date;
      }
    }
    if (month === void 0 || day === void 0) return null;
    const build = (y) => {
      const date = new Date(y, month, day, hour, minute);
      return date.getFullYear() === y && date.getMonth() === month && date.getDate() === day ? date : null;
    };
    if (year !== void 0) return build(year);
    const guess = build(today.getFullYear());
    return guess && guess.getTime() > now + 24 * 60 * 60 * 1e3 ? build(today.getFullYear() - 1) : guess;
  }
  function parseGmailDate(raw, now, source, locale) {
    if (!raw) return null;
    const text2 = raw.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    if (!text2 || text2.length > 200) return null;
    const longDate = parseEnglishLongDate(text2);
    if (longDate) return { iso: longDate.toISOString(), source };
    if (source === "visible" || source === "header" || source === "title") {
      const nowDate = new Date(now);
      const timeOnly = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(text2);
      if (timeOnly) {
        let hour = Number(timeOnly[1]);
        const minute = Number(timeOnly[2]);
        const meridiem = timeOnly[3].toUpperCase();
        if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
          if (meridiem === "PM" && hour !== 12) hour += 12;
          if (meridiem === "AM" && hour === 12) hour = 0;
          const candidate = new Date(
            nowDate.getFullYear(),
            nowDate.getMonth(),
            nowDate.getDate(),
            hour,
            minute,
            0,
            0
          );
          if (candidate.getTime() > now + 10 * 60 * 1e3) {
            candidate.setDate(candidate.getDate() - 1);
          }
          return { iso: candidate.toISOString(), source };
        }
      }
      const monthDay = /^([A-Za-z]{3,9})\s+(\d{1,2})$/.exec(text2);
      if (monthDay) {
        const month = MONTHS[monthDay[1].toLowerCase()];
        const day = Number(monthDay[2]);
        if (month !== void 0) {
          let year = nowDate.getFullYear();
          let candidate = new Date(year, month, day, 0, 0, 0, 0);
          if (candidate.getMonth() !== month || candidate.getDate() !== day) return null;
          if (candidate.getTime() > now + 24 * 60 * 60 * 1e3) {
            year -= 1;
            candidate = new Date(year, month, day, 0, 0, 0, 0);
          }
          return { iso: candidate.toISOString(), source };
        }
      }
      if (locale) {
        const localized = parseLocalizedDate(text2, now, locale);
        if (localized && localized.getTime() <= now + 366 * 24 * 60 * 60 * 1e3) {
          return { iso: localized.toISOString(), source };
        }
      }
      const numeric = Date.parse(text2.replace(/\bat\b/i, " "));
      if (Number.isFinite(numeric) && Math.abs(numeric) <= MAX_SANE_DATE_MS && numeric <= now + 366 * 24 * 60 * 60 * 1e3) {
        return { iso: new Date(numeric).toISOString(), source };
      }
    }
    if (/\d{4}/.test(text2)) {
      const timestamp = Date.parse(text2);
      if (Number.isFinite(timestamp) && Math.abs(timestamp) <= MAX_SANE_DATE_MS && timestamp <= now + 366 * 24 * 60 * 60 * 1e3) {
        return { iso: new Date(timestamp).toISOString(), source };
      }
    }
    return null;
  }
  function latestOf(dates) {
    let best = null;
    for (const candidate of dates) {
      const ms = Date.parse(candidate.iso);
      if (!Number.isFinite(ms)) continue;
      if (!best || ms > best.ms) best = { iso: candidate.iso, source: candidate.source, ms };
    }
    return best ? { iso: best.iso, source: best.source } : null;
  }

  // src/capture/limits.ts
  function byteSize(messages) {
    let total = 0;
    for (const message of messages) total += utf8ByteLength(JSON.stringify(message));
    return total;
  }
  function fitMessagesToBudget(input, maxBytes) {
    const messages = input.map(cloneMessage);
    let total = byteSize(messages);
    if (total <= maxBytes) return { messages, truncated: false };
    let truncated = true;
    for (const message of messages) {
      if (message.html !== void 0 && message.text !== void 0) {
        delete message.html;
        message.truncated = true;
      }
    }
    total = byteSize(messages);
    let progressed = true;
    while (total > maxBytes && progressed) {
      progressed = false;
      for (let i = messages.length - 1; i >= 0 && total > maxBytes; i--) {
        const message = messages[i];
        const field = message.text !== void 0 ? "text" : message.html !== void 0 ? "html" : null;
        if (!field) continue;
        const value = message[field];
        if (value.length === 0) continue;
        const overshoot = total - maxBytes;
        const currentBytes = utf8ByteLength(value);
        const target = Math.max(0, currentBytes - overshoot - 64);
        if (target <= 0) {
          delete message[field];
        } else {
          message[field] = truncateUtf8(value, target).text;
        }
        message.truncated = true;
        total = byteSize(messages);
        progressed = true;
      }
    }
    while (total > maxBytes && messages.length > 0) {
      messages.pop();
      truncated = true;
      total = byteSize(messages);
    }
    return { messages, truncated };
  }
  function cloneMessage(message) {
    return {
      ...message,
      to: [...message.to],
      cc: [...message.cc],
      bcc: [...message.bcc],
      attachments: message.attachments.map((attachment) => ({ ...attachment }))
    };
  }

  // src/capture/gmail-dom.ts
  function cleanText(value) {
    return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  }
  function textOf(el) {
    return cleanText(el?.textContent);
  }
  function attrOf(el, names) {
    if (!el) return "";
    for (const name of names) {
      const value = el.getAttribute(name);
      if (value && value.trim()) return value.trim();
    }
    return "";
  }
  function readableText(el) {
    const inner = el.innerText;
    if (typeof inner === "string" && inner.trim()) {
      return inner.replace(/\u00a0/g, " ").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
    }
    const clone2 = el.cloneNode(true);
    for (const hidden of Array.from(clone2.querySelectorAll("script, style, template, noscript"))) {
      hidden.remove();
    }
    return (clone2.textContent ?? "").replace(/\u00a0/g, " ").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  function capString(value, maxChars) {
    return value.length > maxChars ? value.slice(0, maxChars) : value;
  }
  function dedupeStrings(values, max) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const raw of values) {
      const value = cleanText(raw);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(capString(value, 500));
      if (out.length >= max) break;
    }
    return out;
  }
  function splitList(value) {
    return value.split(/[,;]+/).map((part) => cleanText(part)).filter(Boolean);
  }
  function fallbackIdentity(subject, participants) {
    const input = `${cleanText(subject).toLowerCase()}|${participants.map((p) => cleanText(p).toLowerCase()).join(",")}`;
    let h1 = 2166136261;
    let h2 = 2654435769;
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 ^= code + i;
      h2 = Math.imul(h2, 2246822507) >>> 0;
    }
    return `fb:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  }
  var THREAD_ID_ATTRS = ["data-legacy-thread-id", "data-thread-id", "data-thread-perm-id"];
  var THREAD_ID_SELECTOR = THREAD_ID_ATTRS.map((name) => `[${name}]`).join(", ");
  var BODY_SELECTOR = ".a3s, [data-message-body]";
  var ROW_SELECTOR = 'tr[data-legacy-thread-id], tr[data-thread-id], tr[data-thread-perm-id], tr.zA, [role="listitem"]';
  function normalizeThreadId(raw) {
    const decimal = /^#?thread-f:(\d{1,20})$/.exec(raw);
    return decimal ? BigInt(decimal[1]).toString(16) : raw.replace(/^#/, "");
  }
  function threadIdFromElement(el) {
    return normalizeThreadId(attrOf(el, THREAD_ID_ATTRS));
  }
  function insideBody(el) {
    return Boolean(el.parentElement?.closest(BODY_SELECTOR));
  }
  function outsideBody(root, selector) {
    return Array.from(root.querySelectorAll(selector)).filter((el) => !insideBody(el));
  }
  function firstOutsideBody(root, selector) {
    return outsideBody(root, selector)[0] ?? null;
  }
  function openThreadId(main, heading) {
    const near = threadIdFromElement(heading) || threadIdFromElement(main);
    if (near) return near;
    const el = outsideBody(main, THREAD_ID_SELECTOR).find((candidate) => !candidate.closest(ROW_SELECTOR));
    return threadIdFromElement(el ?? null);
  }
  function threadIdFromHash(doc) {
    const hash = doc.location?.hash ?? "";
    if (!hash || hash.length > 500) return void 0;
    const path = hash.replace(/^#/, "").split(/[?&]/)[0];
    const parts = path.split("/").filter(Boolean);
    const last = parts[parts.length - 1];
    if (!last || last.length < 10 || last.length > 200) return void 0;
    if (!/^[A-Za-z0-9_-]+$/.test(last)) return void 0;
    if (!/[A-Z]/.test(last) && !/[0-9]/.test(last)) return void 0;
    if (/^(inbox|all|sent|drafts|spam|trash|starred|snoozed|important|scheduled)$/i.test(last)) {
      return void 0;
    }
    return last;
  }
  function extractDateFrom(root, now, candidates) {
    const locale = root.ownerDocument.documentElement.lang || void 0;
    for (const candidate of candidates) {
      const el = root.matches(candidate.selector) ? root : firstOutsideBody(root, candidate.selector);
      if (!el) continue;
      const raw = candidate.attr ? el.getAttribute(candidate.attr) : textOf(el);
      const parsed = parseGmailDate(raw, now, candidate.source, locale);
      if (parsed) return parsed;
    }
    return null;
  }
  function rowDate(row, now) {
    const parsed = extractDateFrom(row, now, [
      { selector: "time[datetime]", attr: "datetime", source: "datetime" },
      { selector: "[data-date]", attr: "data-date", source: "title" },
      { selector: ".xW [title]", attr: "title", source: "title" },
      { selector: ".xW[title]", attr: "title", source: "title" },
      { selector: ".bqy[title]", attr: "title", source: "title" },
      { selector: ".xW [data-tooltip]", attr: "data-tooltip", source: "title" },
      { selector: ".xW", source: "visible" },
      { selector: ".bqy", source: "visible" }
    ]);
    return parsed ?? { iso: new Date(now).toISOString(), source: "capture" };
  }
  function messageDate(container, now) {
    const parsed = extractDateFrom(container, now, [
      { selector: "time[datetime]", attr: "datetime", source: "datetime" },
      { selector: "[data-date]", attr: "data-date", source: "title" },
      { selector: ".g3[title]", attr: "title", source: "title" },
      { selector: ".g3 [title]", attr: "title", source: "title" },
      { selector: ".g3", source: "visible" }
    ]);
    return parsed ?? { iso: new Date(now).toISOString(), source: "capture" };
  }
  function extractAccountHint(doc) {
    for (const el of doc.querySelectorAll('[data-account-email], [aria-label*="Google Account" i]')) {
      if (el.closest('[role="main"], .a3s, .zA, .adn')) continue;
      const value = cleanText(el.getAttribute("data-account-email") || el.getAttribute("aria-label") || "");
      if (accountEmail(value)) return capString(value, 200);
    }
    const titles = Array.from(doc.title.matchAll(/ - ([^\s@]+@[^\s@]+)(?= - )/g));
    const address = titles.at(-1)?.[1];
    return address ? capString(address, 200) : void 0;
  }
  function findListRows(main) {
    const chosen = /* @__PURE__ */ new Set();
    const families = /* @__PURE__ */ new Set();
    const trRows = Array.from(
      main.querySelectorAll(
        "tr[data-legacy-thread-id], tr[data-thread-id], tr[data-thread-perm-id], tr.zA"
      )
    );
    for (const row of trRows) {
      chosen.add(row);
      if (threadIdFromElement(row) || row.querySelector("[data-legacy-thread-id], [data-thread-id]")) {
        families.add("list-row:tr-thread-id");
      } else if (row.classList.contains("zA")) {
        families.add("list-row:tr.zA");
      }
    }
    if (chosen.size === 0) {
      for (const item of Array.from(main.querySelectorAll('[role="listitem"]'))) {
        const hasId = Boolean(
          threadIdFromElement(item) || item.querySelector("[data-legacy-thread-id], [data-thread-id]")
        );
        const hasSubject = Boolean(item.querySelector(".bog"));
        if (hasId || hasSubject) {
          chosen.add(item);
          families.add(hasId ? "list-row:listitem-thread-id" : "list-row:listitem-subject");
        }
      }
    }
    return { rows: Array.from(chosen), families: Array.from(families) };
  }
  function extractParticipants(row) {
    const emails = Array.from(row.querySelectorAll(".yX [email], .yW [email]"));
    if (emails.length > 0) {
      const values = emails.map((el) => {
        const email = attrOf(el, ["email"]);
        const name = attrOf(el, ["name"]);
        if (email) return name ? `${name} <${email}>` : email;
        return name || textOf(el);
      });
      const deduped = dedupeStrings(values, MAX_PARTICIPANTS);
      if (deduped.length > 0) return deduped;
    }
    const spans = Array.from(row.querySelectorAll(".yX span, .yW span"));
    if (spans.length > 0) {
      const deduped = dedupeStrings(
        spans.map((span) => textOf(span)),
        MAX_PARTICIPANTS
      );
      if (deduped.length > 0) return deduped;
    }
    const author = textOf(row.querySelector(".yX")) || textOf(row.querySelector(".yW"));
    if (author) return dedupeStrings(splitList(author), MAX_PARTICIPANTS);
    return [];
  }
  function extractLabels(row) {
    const values = [];
    for (const el of Array.from(row.querySelectorAll(".at, [data-label]"))) {
      values.push(attrOf(el, ["data-label"]) || textOf(el));
    }
    return dedupeStrings(values, MAX_LABELS).map((label) => capString(label, 200));
  }
  function extractRow(row, now) {
    const stableId = threadIdFromElement(row) || threadIdFromElement(row.querySelector(THREAD_ID_SELECTOR));
    const subject = capString(
      cleanText(textOf(row.querySelector(".bog")) || attrOf(row, ["data-subject"])),
      MAX_SUBJECT_CHARS
    );
    const participants = extractParticipants(row);
    const snippet = capString(
      cleanText(textOf(row.querySelector(".y2")) || attrOf(row, ["data-snippet"])),
      MAX_SNIPPET_CHARS
    );
    if (!subject && participants.length === 0 && !snippet && !stableId) return null;
    const date = rowDate(row, now);
    const starEl = row.querySelector(".T-KT, .starred, [data-starred]");
    let starred = false;
    if (starEl) {
      const aria = (starEl.getAttribute("aria-label") ?? "").toLowerCase();
      const data = starEl.getAttribute("data-starred");
      starred = data === "true" || aria.includes("starred") && !aria.includes("not starred");
    }
    const unread = row.classList.contains("zE") || row.getAttribute("data-unread") === "true" || Boolean(row.querySelector('[data-unread="true"]'));
    const fallback = !stableId;
    const nativeId = stableId || fallbackIdentity(subject, participants);
    return {
      nativeId: capString(nativeId, 500),
      fallbackId: fallback,
      subject,
      participants,
      snippet,
      labels: extractLabels(row),
      unread,
      starred,
      latestDate: date.iso,
      dateSource: date.source
    };
  }
  function findMessageContainers(main) {
    const families = [];
    const attrEls = outsideBody(main, "[data-message-id], [data-legacy-message-id], [data-message-key]");
    if (attrEls.length > 0) {
      const expanded = attrEls.map((el) => el.closest(".adn") ?? el);
      const unique = dedupeElements(expanded);
      const filtered = unique.filter(
        (candidate) => Boolean(candidate.querySelector(BODY_SELECTOR) || candidate.matches(".a3s"))
      );
      if (filtered.length > 0) {
        families.push("messages:message-id-attr");
        return { containers: dropOuterDuplicates(filtered), families };
      }
    }
    const adn = outsideBody(main, ".adn");
    if (adn.length > 0) {
      families.push("messages:.adn");
      return { containers: dropOuterDuplicates(adn), families };
    }
    const bodies = outsideBody(main, ".a3s");
    if (bodies.length > 0) {
      families.push("messages:.a3s");
      return { containers: dropOuterDuplicates(bodies), families };
    }
    return { containers: [], families };
  }
  function dedupeElements(elements) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const el of elements) {
      if (!seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    }
    return out;
  }
  function dropOuterDuplicates(elements) {
    return elements.filter(
      (candidate) => !elements.some((other) => other !== candidate && candidate.contains(other))
    );
  }
  function extractFrom(container) {
    const gd = firstOutsideBody(container, ".gD");
    const explicit = attrOf(gd, ["data-from"]) || attrOf(container, ["data-from"]);
    if (explicit) return capString(cleanText(explicit), 1e3);
    if (gd) {
      const email = attrOf(gd, ["email"]);
      const name = attrOf(gd, ["name"]);
      if (email) {
        const visible = cleanText(textOf(gd)) || name;
        return capString(visible && !visible.includes("@") ? `${visible} <${email}>` : name ? `${name} <${email}>` : email, 1e3);
      }
      const text2 = textOf(gd);
      if (text2) return capString(text2, 1e3);
      const title = attrOf(gd, ["title"]);
      if (title) return capString(title, 1e3);
    }
    const emailEl = firstOutsideBody(container, "[email]");
    if (emailEl) {
      const email = attrOf(emailEl, ["email"]);
      const name = attrOf(emailEl, ["name"]);
      if (email) return capString(name ? `${name} <${email}>` : email, 1e3);
    }
    return capString(cleanText(attrOf(firstOutsideBody(container, "[data-from]"), ["data-from"])), 1e3);
  }
  function extractRecipients(container, which) {
    const attrValue = attrOf(container, [which]) || attrOf(firstOutsideBody(container, `[${which}]`), [which]);
    if (attrValue) return dedupeStrings(splitList(attrValue), MAX_PARTICIPANTS);
    if (which === "data-to") {
      const g2 = firstOutsideBody(container, ".g2");
      const text2 = textOf(g2).replace(/^to\s+/i, "");
      if (text2) return dedupeStrings(splitList(text2), MAX_PARTICIPANTS);
    }
    return [];
  }
  function extractAttachments(container) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const el of outsideBody(
      container,
      "[data-attachment-name], .aQH [download], .aQH [data-tooltip]"
    )) {
      const name = cleanText(
        el.getAttribute("data-attachment-name") || el.getAttribute("download") || el.getAttribute("data-tooltip") || textOf(el)
      );
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ name: capString(name, 500) });
      if (out.length >= MAX_ATTACHMENTS) break;
    }
    return out;
  }
  var EMPTY_BODY = { source: "", text: "", html: "", truncated: false };
  var bodyCache = /* @__PURE__ */ new WeakMap();
  function readBody(el, win) {
    const source = el.innerHTML;
    const cached = bodyCache.get(el);
    if (cached && cached.source === source) return cached;
    const text2 = truncateUtf8(readableText(el), MAX_TEXT_BYTES);
    const clean = source.trim() ? sanitizeHtmlAtCapture(source, win) : "";
    const html2 = truncateUtf8(clean.trim() ? clean : "", MAX_HTML_BYTES);
    const content = {
      source,
      text: text2.text,
      html: html2.text,
      truncated: text2.truncated || html2.truncated
    };
    bodyCache.set(el, content);
    return content;
  }
  function extractOpenThread(doc, main, now, accountHint) {
    const { containers, families } = findMessageContainers(main);
    if (containers.length === 0) {
      return { thread: null, families, messagesMatched: 0, bodiesMatched: 0 };
    }
    const heading = firstOutsideBody(main, "h2.hP, h2[data-thread-subject]");
    let subject = capString(cleanText(textOf(heading)), MAX_SUBJECT_CHARS);
    if (heading) families.push("thread-heading:h2.hP");
    let messagesMatched = 0;
    let bodiesMatched = 0;
    let anyTruncated = false;
    const messages = [];
    for (const container of containers) {
      if (messages.length >= MAX_SNAPSHOT_MESSAGES) {
        anyTruncated = true;
        break;
      }
      const bodyEl = container.querySelector(".a3s") ?? container.querySelector("[data-message-body]") ?? (container.matches(".a3s") ? container : null);
      const from = extractFrom(container);
      if (!bodyEl && !from) continue;
      messagesMatched += 1;
      if (bodyEl) {
        bodiesMatched += 1;
        if (families.length === 0 || !families.includes("body:.a3s")) families.push("body:.a3s");
      }
      const body = bodyEl ? readBody(bodyEl, doc.defaultView) : EMPTY_BODY;
      const date = messageDate(container, now);
      const msgSubject = capString(cleanText(textOf(firstOutsideBody(container, ".hP"))), MAX_SUBJECT_CHARS);
      const message = {
        from,
        to: extractRecipients(container, "data-to"),
        cc: extractRecipients(container, "data-cc"),
        bcc: [],
        subject: msgSubject,
        date: date.iso,
        dateSource: date.source,
        truncated: body.truncated,
        attachments: extractAttachments(container)
      };
      const nativeId2 = attrOf(container, ["data-message-id", "data-legacy-message-id", "data-message-key"]);
      if (nativeId2) message.nativeId = capString(nativeId2, 500);
      if (body.text) message.text = body.text;
      if (body.html) message.html = body.html;
      messages.push(message);
    }
    if (messages.length === 0) {
      return { thread: null, families, messagesMatched, bodiesMatched };
    }
    if (!subject) {
      const firstWithSubject = messages.find((message) => message.subject);
      subject = firstWithSubject ? firstWithSubject.subject : "";
    }
    for (const message of messages) {
      if (!message.subject) message.subject = subject;
    }
    const participants = dedupeStrings(
      messages.map((message) => message.from).filter(Boolean),
      MAX_PARTICIPANTS
    );
    const fitted = fitMessagesToBudget(messages, MAX_CONVERSATION_BYTES);
    if (fitted.truncated) anyTruncated = true;
    const latest = latestOf(
      fitted.messages.map((message) => ({
        iso: message.date,
        source: message.dateSource
      }))
    );
    const stableId = openThreadId(main, heading) || threadIdFromHash(doc);
    const fallback = !stableId;
    const nativeId = capString(stableId || fallbackIdentity(subject, participants), 500);
    if (stableId) families.push("thread-id:stable");
    const thread = {
      nativeId,
      fallbackId: fallback,
      subject,
      participants,
      latestDate: latest?.iso ?? new Date(now).toISOString(),
      dateSource: latest?.source ?? "capture",
      messages: fitted.messages,
      truncated: anyTruncated
    };
    void accountHint;
    return { thread, families, messagesMatched, bodiesMatched };
  }
  function extractGmailSnapshot(doc, now = Date.now()) {
    const win = doc.defaultView;
    if (!win) throw new Error("no-window");
    const main = doc.querySelector('[role="main"]') ?? doc.body;
    const account = extractAccountHint(doc);
    const families = [];
    const { rows, families: rowFamilies } = findListRows(main);
    for (const family of rowFamilies) if (!families.includes(family)) families.push(family);
    const listRows = [];
    const seenRowIds = /* @__PURE__ */ new Set();
    let fallbackRows = 0;
    for (const row of rows) {
      if (listRows.length >= MAX_SNAPSHOT_LIST_ROWS) break;
      const parsed = extractRow(row, now);
      if (!parsed) continue;
      if (seenRowIds.has(parsed.nativeId)) continue;
      seenRowIds.add(parsed.nativeId);
      if (parsed.fallbackId) fallbackRows += 1;
      listRows.push(parsed);
    }
    const threadResult = extractOpenThread(doc, main, now, account);
    for (const family of threadResult.families) {
      if (!families.includes(family)) families.push(family);
    }
    const health = {
      adapterVersion: ADAPTER_VERSION,
      listRowsMatched: listRows.length,
      listRowsFallbackIdentity: fallbackRows,
      threadsMatched: threadResult.thread ? 1 : 0,
      messagesMatched: threadResult.messagesMatched,
      messageBodiesMatched: threadResult.bodiesMatched,
      locatorFamilies: families.slice(0, 20)
    };
    const snapshot = {
      adapterVersion: ADAPTER_VERSION,
      capturedAt: now,
      listRows,
      openThread: threadResult.thread,
      selectorHealth: health
    };
    if (account) snapshot.accountHint = account;
    return snapshot;
  }

  // src/content/reminder.ts
  var UnlockReminder = class {
    host = null;
    dismissed = false;
    onUnlock;
    constructor(onUnlock) {
      this.onUnlock = onUnlock;
    }
    update(show) {
      if (!show) this.dismissed = false;
      if (show && !this.dismissed) this.show();
      else this.hide();
    }
    hide() {
      this.host?.remove();
      this.host = null;
    }
    show() {
      if (this.host) return;
      const host = document.createElement("div");
      host.style.cssText = "all: initial; position: fixed; left: 24px; bottom: 24px; z-index: 2147483646;";
      const root = host.attachShadow({ mode: "closed" });
      const box = document.createElement("div");
      box.setAttribute("role", "status");
      box.style.cssText = "display: flex; align-items: center; gap: 8px; max-width: 420px; padding: 10px 10px 10px 18px; border-radius: 16px;background: #2f3033; color: #f1f0f4; font: 14px/1.4 Roboto, system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.3);";
      const text2 = document.createElement("span");
      text2.textContent = "Offline Gmail is locked, so new mail isn\u2019t being saved.";
      const unlock = this.button("Unlock", "#a8c7fa", () => {
        this.hide();
        this.dismissed = true;
        this.onUnlock();
      });
      const dismiss = this.button("Dismiss", "#c4c7c5", () => {
        this.hide();
        this.dismissed = true;
      });
      box.append(text2, unlock, dismiss);
      root.append(box);
      document.documentElement.append(host);
      this.host = host;
    }
    button(label, color, onClick) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.style.cssText = `flex-shrink: 0; padding: 8px 10px; border: 0; border-radius: 999px; background: none; color: ${color};font: inherit; font-weight: 600; cursor: pointer;`;
      button.addEventListener("click", (event) => {
        if (event.isTrusted) onClick();
      });
      return button;
    }
  };

  // src/content/index.ts
  var ACTIVITY_PRIORITY = {
    mutations: 0,
    visibility: 1,
    focus: 1,
    navigation: 2,
    restore: 2
  };
  function isGmailPage() {
    return location.protocol === "https:" && location.hostname === "mail.google.com";
  }
  function start() {
    const api = getApi();
    const globalState = globalThis;
    if (globalState.__gmailOfflineAccessLoaded) return;
    globalState.__gmailOfflineAccessLoaded = true;
    if (!isGmailPage()) return;
    let alive = true;
    let quietTimer;
    let maxTimer;
    let pendingKind = "mutations";
    let lastImmediateAt = 0;
    const reminder = new UnlockReminder(() => void send({ type: "gmail.openViewer", at: Date.now() }));
    const stop = () => {
      alive = false;
      reminder.update(false);
      if (quietTimer !== void 0) clearTimeout(quietTimer);
      if (maxTimer !== void 0) clearTimeout(maxTimer);
      observer?.disconnect();
    };
    const send = async (message) => {
      if (!alive) return;
      try {
        const reply = await api.runtime.sendMessage(message);
        if (isRecord(reply) && typeof reply.remindUnlock === "boolean") reminder.update(reply.remindUnlock);
      } catch {
        if (!api.runtime?.id) stop();
      }
    };
    const clearTimers = () => {
      if (quietTimer !== void 0) {
        clearTimeout(quietTimer);
        quietTimer = void 0;
      }
      if (maxTimer !== void 0) {
        clearTimeout(maxTimer);
        maxTimer = void 0;
      }
    };
    const flush = () => {
      clearTimers();
      const kind = pendingKind;
      pendingKind = "mutations";
      lastImmediateAt = kind === "mutations" ? lastImmediateAt : Date.now();
      void send({ type: "gmail.activity", kind, at: Date.now() });
    };
    const queue = (kind) => {
      if (!alive) return;
      if (ACTIVITY_PRIORITY[kind] > ACTIVITY_PRIORITY[pendingKind]) pendingKind = kind;
      if (kind === "mutations" && document.hidden) {
        if (maxTimer === void 0) maxTimer = setTimeout(flush, HIDDEN_CAPTURE_DELAY_MS);
        return;
      }
      if (kind === "mutations") {
        if (quietTimer !== void 0) clearTimeout(quietTimer);
        quietTimer = setTimeout(flush, CAPTURE_DEBOUNCE_MS);
        if (maxTimer === void 0) maxTimer = setTimeout(flush, CAPTURE_MAX_WAIT_MS);
        return;
      }
      const now = Date.now();
      if (now - lastImmediateAt < 400 && quietTimer !== void 0) {
        return;
      }
      flush();
    };
    let observer;
    const beginObserving = () => {
      if (observer || !alive) return;
      const target = document.body ?? document.documentElement;
      if (!target) return;
      observer = new MutationObserver(() => queue("mutations"));
      observer.observe(target, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          "class",
          "aria-label",
          "aria-selected",
          "title",
          "data-legacy-thread-id",
          "data-thread-id"
        ]
      });
    };
    window.addEventListener("hashchange", () => queue("navigation"));
    window.addEventListener("popstate", () => queue("navigation"));
    window.addEventListener("focus", () => queue("focus"));
    window.addEventListener("pageshow", () => queue("restore"));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) queue("visibility");
    });
    api.runtime.onMessage.addListener(
      (message, sender, sendResponse) => {
        if (!isCaptureRequest(message)) return false;
        if (sender && sender.id && sender.id !== api.runtime.id) return false;
        reminder.update(false);
        try {
          const snapshot = extractGmailSnapshot(document, Date.now());
          const fingerprint = snapshotFingerprint(snapshot);
          const reply = { ok: true, generation: message.generation, requestId: message.requestId };
          sendResponse(
            fingerprint === message.knownFingerprint ? { ...reply, unchanged: true } : { ...reply, fingerprint, snapshot }
          );
        } catch {
          sendResponse({
            ok: false,
            generation: message.generation,
            requestId: message.requestId,
            error: "extract-failed"
          });
        }
        return false;
      }
    );
    beginObserving();
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", beginObserving, { once: true });
    }
    void send({ type: "gmail.hello", at: Date.now() });
  }
  start();
})();
