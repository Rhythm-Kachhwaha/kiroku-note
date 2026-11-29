var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// node_modules/hono/dist/http-exception.js
var HTTPException = class extends Error {
  static {
    __name(this, "HTTPException");
  }
  res;
  status;
  /**
  * Creates an instance of `HTTPException`.
  * @param status - HTTP status code for the exception. Defaults to 500.
  * @param options - Additional options for the exception.
  */
  constructor(status = 500, options) {
    super(options?.message, { cause: options?.cause });
    this.res = options?.res;
    this.status = status;
  }
  /**
  * Returns the response object associated with the exception.
  * If a response object is not provided, a new response is created with the error message and status code.
  * @returns The response object.
  */
  getResponse() {
    if (this.res) return new Response(this.res.body, {
      status: this.status,
      headers: this.res.headers
    });
    return new Response(this.message, { status: this.status });
  }
};

// node_modules/hono/dist/request/constants.js
var GET_MATCH_RESULT = /* @__PURE__ */ Symbol();

// node_modules/hono/dist/utils/buffer.js
var bufferToFormData = /* @__PURE__ */ __name((arrayBuffer, contentType) => {
  return new Response(arrayBuffer, { headers: { "Content-Type": contentType.replace(/^[^;]+/, (mediaType) => mediaType.toLowerCase()) } }).formData();
}, "bufferToFormData");

// node_modules/hono/dist/utils/body.js
var MAX_NESTED_OBJECTS = 1e4;
var isRawRequest = /* @__PURE__ */ __name((request) => "headers" in request, "isRawRequest");
var parseBody = /* @__PURE__ */ __name(async (request, options = /* @__PURE__ */ Object.create(null)) => {
  const { all = false, dot = false } = options;
  const mediaType = (isRawRequest(request) ? request.headers : request.raw.headers).get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (mediaType === "multipart/form-data" || mediaType === "application/x-www-form-urlencoded") return parseFormData(request, {
    all,
    dot
  });
  return {};
}, "parseBody");
async function parseFormData(request, options) {
  if (!isRawRequest(request) && request.bodyCache.formData) return convertFormDataToBodyData(await request.bodyCache.formData, options);
  const headers = isRawRequest(request) ? request.headers : request.raw.headers;
  const arrayBuffer = await request.arrayBuffer();
  const formDataPromise = bufferToFormData(arrayBuffer, headers.get("Content-Type") || "");
  if (!isRawRequest(request)) request.bodyCache.formData = formDataPromise;
  const formData = await formDataPromise;
  if (formData) return convertFormDataToBodyData(formData, options);
  return {};
}
__name(parseFormData, "parseFormData");
function convertFormDataToBodyData(formData, options) {
  const form = /* @__PURE__ */ Object.create(null);
  const nestingState = { count: 0 };
  formData.forEach((value, key) => {
    if (!(options.all || key.endsWith("[]"))) form[key] = value;
    else handleParsingAllValues(form, key, value);
  });
  if (options.dot) Object.entries(form).forEach(([key, value]) => {
    if (key.includes(".")) {
      handleParsingNestedValues(form, key, value, nestingState);
      delete form[key];
    }
  });
  return form;
}
__name(convertFormDataToBodyData, "convertFormDataToBodyData");
var handleParsingAllValues = /* @__PURE__ */ __name((form, key, value) => {
  if (form[key] !== void 0) {
    if (Array.isArray(form[key])) form[key].push(value);
    else form[key] = [form[key], value];
  } else if (!key.endsWith("[]")) form[key] = value;
  else form[key] = [value];
}, "handleParsingAllValues");
var handleParsingNestedValues = /* @__PURE__ */ __name((form, key, value, state) => {
  if (/(?:^|\.)__proto__\./.test(key)) return;
  let nestedForm = form;
  const keys = key.split(".", 34);
  if (keys.length > 33) throwNestingLimitExceeded();
  keys.forEach((key2, index) => {
    if (index === keys.length - 1) nestedForm[key2] = value;
    else {
      if (!nestedForm[key2] || typeof nestedForm[key2] !== "object" || Array.isArray(nestedForm[key2]) || nestedForm[key2] instanceof File) {
        if (state.count++ >= MAX_NESTED_OBJECTS) throwNestingLimitExceeded();
        nestedForm[key2] = /* @__PURE__ */ Object.create(null);
      }
      nestedForm = nestedForm[key2];
    }
  });
}, "handleParsingNestedValues");
var throwNestingLimitExceeded = /* @__PURE__ */ __name(() => {
  throw new Error("Nesting limit exceeded");
}, "throwNestingLimitExceeded");

// node_modules/hono/dist/utils/url.js
var splitPath = /* @__PURE__ */ __name((path) => {
  const paths = path.split("/");
  if (paths[0] === "") paths.shift();
  return paths;
}, "splitPath");
var splitRoutingPath = /* @__PURE__ */ __name((routePath2) => {
  const { groups, path } = extractGroupsFromPath(routePath2);
  const paths = splitPath(path);
  return replaceGroupMarks(paths, groups);
}, "splitRoutingPath");
var extractGroupsFromPath = /* @__PURE__ */ __name((path) => {
  const groups = [];
  path = path.replace(/\{[^}]+\}/g, (match2, index) => {
    const mark = `@${index}`;
    groups.push([mark, match2]);
    return mark;
  });
  return {
    groups,
    path
  };
}, "extractGroupsFromPath");
var replaceGroupMarks = /* @__PURE__ */ __name((paths, groups) => {
  for (let i = groups.length - 1; i >= 0; i--) {
    const [mark] = groups[i];
    for (let j = paths.length - 1; j >= 0; j--) if (paths[j].includes(mark)) {
      paths[j] = paths[j].replace(mark, groups[i][1]);
      break;
    }
  }
  return paths;
}, "replaceGroupMarks");
var patternCache = {};
var getPattern = /* @__PURE__ */ __name((label, next) => {
  if (label === "*") return "*";
  const match2 = label.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
  if (match2) {
    const cacheKey = `${label}#${next}`;
    if (!patternCache[cacheKey]) {
      if (match2[2]) patternCache[cacheKey] = next && next[0] !== ":" && next[0] !== "*" ? [
        cacheKey,
        match2[1],
        new RegExp(`^${match2[2]}(?=/${next})`)
      ] : [
        label,
        match2[1],
        new RegExp(`^${match2[2]}$`)
      ];
      else patternCache[cacheKey] = [
        label,
        match2[1],
        true
      ];
    }
    return patternCache[cacheKey];
  }
  return null;
}, "getPattern");
var tryDecode = /* @__PURE__ */ __name((str, decoder) => {
  try {
    return decoder(str);
  } catch {
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, (match2) => {
      try {
        return decoder(match2);
      } catch {
        return match2;
      }
    });
  }
}, "tryDecode");
var decodeURIWithPreservedPercent = /* @__PURE__ */ __name((value) => decodeURI(value.includes("%25") ? value.replace(/%25/g, "%2525") : value), "decodeURIWithPreservedPercent");
var getPath = /* @__PURE__ */ __name((request) => {
  const url = request.url;
  const start = url.indexOf("/", url.indexOf(":") + 4);
  let i = start;
  for (; i < url.length; i++) {
    const charCode = url.charCodeAt(i);
    if (charCode === 37) {
      const queryIndex = url.indexOf("?", i);
      const hashIndex = url.indexOf("#", i);
      const end = queryIndex === -1 ? hashIndex === -1 ? void 0 : hashIndex : hashIndex === -1 ? queryIndex : Math.min(queryIndex, hashIndex);
      const path = url.slice(start, end);
      const decoded = tryDecode(path, decodeURIWithPreservedPercent);
      if (/%(?![0-9A-Fa-f]{2})/.test(path)) {
        const rewritten = new URL("http://localhost");
        rewritten.pathname = decoded.replace(/[\\\t\n\r]/g, encodeURIComponent);
        if (tryDecode(rewritten.pathname, decodeURIWithPreservedPercent) !== decoded) return tryDecode(path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"), decodeURIWithPreservedPercent);
      }
      return decoded;
    } else if (charCode === 63 || charCode === 35) break;
  }
  return url.slice(start, i);
}, "getPath");
var getPathNoStrict = /* @__PURE__ */ __name((request) => {
  const result = getPath(request);
  return result.length > 1 && result.at(-1) === "/" ? result.slice(0, -1) : result;
}, "getPathNoStrict");
var mergePath = /* @__PURE__ */ __name((base, sub, ...rest) => {
  if (rest.length) sub = mergePath(sub, ...rest);
  return `${base?.[0] === "/" ? "" : "/"}${base}${sub === "/" ? "" : `${base?.at(-1) === "/" ? "" : "/"}${sub?.[0] === "/" ? sub.slice(1) : sub}`}`;
}, "mergePath");
var checkOptionalParameter = /* @__PURE__ */ __name((path) => {
  if (path.charCodeAt(path.length - 1) !== 63 || !path.includes(":")) return null;
  const segments = path.split("/");
  const results = [];
  let basePath = "";
  segments.forEach((segment) => {
    if (segment !== "" && !/\:/.test(segment)) basePath += "/" + segment;
    else if (/\:/.test(segment)) {
      if (segment.charCodeAt(segment.length - 1) === 63) {
        if (results.length === 0 && basePath === "") results.push("/");
        else results.push(basePath);
        const optionalSegment = segment.slice(0, -1);
        basePath += "/" + optionalSegment;
        results.push(basePath);
      } else basePath += "/" + segment;
    }
  });
  return results.filter((v, i, a) => a.indexOf(v) === i);
}, "checkOptionalParameter");
var tryDecodeURIComponent = /* @__PURE__ */ __name((str) => str.indexOf("%") !== -1 ? tryDecode(str, decodeURIComponent_) : str, "tryDecodeURIComponent");
var _decodeURI = /* @__PURE__ */ __name((value) => {
  if (value.indexOf("+") !== -1) value = value.replace(/\+/g, " ");
  return tryDecodeURIComponent(value);
}, "_decodeURI");
var _getQueryParam = /* @__PURE__ */ __name((url, key, multiple) => {
  const hashIndex = url.indexOf("#", 8);
  if (hashIndex !== -1) url = url.slice(0, hashIndex);
  let encoded;
  if (!multiple && key && !/[%+&=]/.test(key)) {
    const queryIndex = url.indexOf("?", 8);
    let keyIndex2 = queryIndex;
    if (keyIndex2 === -1) return;
    if (!url.startsWith(key, keyIndex2 + 1)) keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    while (keyIndex2 !== -1) {
      const trailingKeyCode = url.charCodeAt(keyIndex2 + key.length + 1);
      if (trailingKeyCode === 61 || trailingKeyCode === 38 || isNaN(trailingKeyCode)) {
        if (keyIndex2 > queryIndex && /(?:^|&)[^=&]*[%+]/.test(url.slice(queryIndex + 1, keyIndex2))) break;
        if (trailingKeyCode === 61) {
          const valueIndex = keyIndex2 + key.length + 2;
          const endIndex = url.indexOf("&", valueIndex);
          return _decodeURI(url.slice(valueIndex, endIndex === -1 ? void 0 : endIndex));
        }
        return "";
      }
      keyIndex2 = url.indexOf(`&${key}`, keyIndex2 + 1);
    }
    encoded = /[%+]/.test(url);
    if (!encoded) return;
  }
  const results = /* @__PURE__ */ Object.create(null);
  encoded ??= /[%+]/.test(url);
  let keyIndex = url.indexOf("?", 8);
  while (keyIndex !== -1) {
    const nextKeyIndex = url.indexOf("&", keyIndex + 1);
    let valueIndex = url.indexOf("=", keyIndex);
    if (valueIndex > nextKeyIndex && nextKeyIndex !== -1) valueIndex = -1;
    let name = url.slice(keyIndex + 1, valueIndex === -1 ? nextKeyIndex === -1 ? void 0 : nextKeyIndex : valueIndex);
    if (encoded) name = _decodeURI(name);
    keyIndex = nextKeyIndex;
    if (name === "") continue;
    let value;
    if (valueIndex === -1) value = "";
    else {
      value = url.slice(valueIndex + 1, nextKeyIndex === -1 ? void 0 : nextKeyIndex);
      if (encoded) value = _decodeURI(value);
    }
    if (multiple) {
      if (!(results[name] && Array.isArray(results[name]))) results[name] = [];
      results[name].push(value);
    } else results[name] ??= value;
  }
  return key ? results[key] : results;
}, "_getQueryParam");
var getQueryParam = _getQueryParam;
var getQueryParams = /* @__PURE__ */ __name((url, key) => {
  return _getQueryParam(url, key, true);
}, "getQueryParams");
var decodeURIComponent_ = decodeURIComponent;

// node_modules/hono/dist/request.js
var HonoRequest = class {
  static {
    __name(this, "HonoRequest");
  }
  /**
  * `.raw` can get the raw Request object.
  *
  * @see {@link https://hono.dev/docs/api/request#raw}
  *
  * @example
  * ```ts
  * // For Cloudflare Workers
  * app.post('/', async (c) => {
  *   const metadata = c.req.raw.cf?.hostMetadata?
  *   ...
  * })
  * ```
  */
  raw;
  #validatedData;
  #matchResult;
  routeIndex = 0;
  /**
  * `.path` can get the pathname of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#path}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const pathname = c.req.path // `/about/me`
  * })
  * ```
  */
  path;
  bodyCache = {};
  constructor(request, path = "/", matchResult = [[]]) {
    this.raw = request;
    this.path = path;
    this.#matchResult = matchResult;
  }
  param(key) {
    return key ? this.#getDecodedParam(key) : this.#getAllDecodedParams();
  }
  #getDecodedParam(key) {
    const paramKey = this.#matchResult[0][this.routeIndex]?.[1][key];
    const param = this.#getParamValue(paramKey);
    return param && tryDecodeURIComponent(param);
  }
  #getAllDecodedParams() {
    const decoded = {};
    const keys = Object.keys(this.#matchResult[0][this.routeIndex]?.[1] ?? {});
    for (const key of keys) {
      const value = this.#getParamValue(this.#matchResult[0][this.routeIndex][1][key]);
      if (value !== void 0) decoded[key] = tryDecodeURIComponent(value);
    }
    return decoded;
  }
  #getParamValue(paramKey) {
    return this.#matchResult[1] ? this.#matchResult[1][paramKey] : paramKey;
  }
  query(key) {
    return getQueryParam(this.url, key);
  }
  queries(key) {
    return getQueryParams(this.url, key);
  }
  header(name) {
    if (name) return this.raw.headers.get(name) ?? void 0;
    const headerData = /* @__PURE__ */ Object.create(null);
    this.raw.headers.forEach((value, key) => {
      headerData[key] = value;
    });
    return headerData;
  }
  async parseBody(options) {
    return parseBody(this, options);
  }
  #cachedBody = /* @__PURE__ */ __name((key) => {
    const { bodyCache, raw: raw2 } = this;
    const cachedBody = bodyCache[key];
    if (cachedBody) return cachedBody;
    for (const anyCachedKey in bodyCache) return bodyCache[anyCachedKey].then((body) => {
      if (anyCachedKey === "json") body = JSON.stringify(body);
      const contentType = anyCachedKey === "formData" ? void 0 : raw2.headers.get("content-type");
      return new Response(body, { headers: contentType ? { "Content-Type": contentType } : void 0 })[key]();
    });
    return bodyCache[key] = raw2[key]();
  }, "#cachedBody");
  /**
  * `.json()` can parse Request body of type `application/json`
  *
  * @see {@link https://hono.dev/docs/api/request#json}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.json()
  * })
  * ```
  */
  json() {
    return this.#cachedBody("text").then((text) => JSON.parse(text));
  }
  /**
  * `.text()` can parse Request body of type `text/plain`
  *
  * @see {@link https://hono.dev/docs/api/request#text}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.text()
  * })
  * ```
  */
  text() {
    return this.#cachedBody("text");
  }
  /**
  * `.arrayBuffer()` parse Request body as an `ArrayBuffer`
  *
  * @see {@link https://hono.dev/docs/api/request#arraybuffer}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.arrayBuffer()
  * })
  * ```
  */
  arrayBuffer() {
    return this.#cachedBody("arrayBuffer");
  }
  /**
  * `.bytes()` parses the request body as a `Uint8Array`.
  *
  * @see {@link https://hono.dev/docs/api/request#bytes}
  *
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.bytes()
  * })
  * ```
  */
  bytes() {
    return this.#cachedBody("arrayBuffer").then((buffer) => new Uint8Array(buffer));
  }
  /**
  * Parses the request body as a `Blob`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.blob();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#blob
  */
  blob() {
    return this.#cachedBody("blob");
  }
  /**
  * Parses the request body as `FormData`.
  * @example
  * ```ts
  * app.post('/entry', async (c) => {
  *   const body = await c.req.formData();
  * });
  * ```
  * @see https://hono.dev/docs/api/request#formdata
  */
  formData() {
    return this.#cachedBody("formData");
  }
  /**
  * Adds validated data to the request.
  *
  * @param target - The target of the validation.
  * @param data - The validated data to add.
  */
  addValidatedData(target, data) {
    (this.#validatedData ??= {})[target] = data;
  }
  valid(target) {
    return this.#validatedData?.[target];
  }
  /**
  * `.url` can get the request url strings.
  *
  * @see {@link https://hono.dev/docs/api/request#url}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const url = c.req.url // `http://localhost:8787/about/me`
  *   ...
  * })
  * ```
  */
  get url() {
    return this.raw.url;
  }
  /**
  * `.method` can get the method name of the request.
  *
  * @see {@link https://hono.dev/docs/api/request#method}
  *
  * @example
  * ```ts
  * app.get('/about/me', (c) => {
  *   const method = c.req.method // `GET`
  * })
  * ```
  */
  get method() {
    return this.raw.method;
  }
  get [GET_MATCH_RESULT]() {
    return this.#matchResult;
  }
  /**
  * `.matchedRoutes` can return a matched route in the handler
  *
  * @deprecated
  *
  * Use matchedRoutes helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#matchedroutes}
  *
  * @example
  * ```ts
  * app.use('*', async function logger(c, next) {
  *   await next()
  *   c.req.matchedRoutes.forEach(({ handler, method, path }, i) => {
  *     const name = handler.name || (handler.length < 2 ? '[handler]' : '[middleware]')
  *     console.log(
  *       method,
  *       ' ',
  *       path,
  *       ' '.repeat(Math.max(10 - path.length, 0)),
  *       name,
  *       i === c.req.routeIndex ? '<- respond from here' : ''
  *     )
  *   })
  * })
  * ```
  */
  get matchedRoutes() {
    return this.#matchResult[0].map(([[, route]]) => route);
  }
  /**
  * `.routePath` can retrieve the path registered within the handler
  *
  * @deprecated
  *
  * Use routePath helper defined in "hono/route" instead.
  *
  * @see {@link https://hono.dev/docs/api/request#routepath}
  *
  * @example
  * ```ts
  * app.get('/posts/:id', (c) => {
  *   return c.json({ path: c.req.routePath })
  * })
  * ```
  */
  get routePath() {
    return this.#matchResult[0].map(([[, route]]) => route)[this.routeIndex].path;
  }
};

// node_modules/hono/dist/utils/html.js
var HtmlEscapedCallbackPhase = {
  Stringify: 1,
  BeforeStream: 2,
  Stream: 3
};
var raw = /* @__PURE__ */ __name((value, callbacks) => {
  const escapedString = new String(value);
  escapedString.isEscaped = true;
  escapedString.callbacks = callbacks;
  return escapedString;
}, "raw");
var resolveCallback = /* @__PURE__ */ __name(async (str, phase, preserveCallbacks, context, buffer) => {
  if (typeof str === "object" && !(str instanceof String)) {
    if (!(str instanceof Promise)) str = str.toString();
    if (str instanceof Promise) str = await str;
  }
  const callbacks = str.callbacks;
  if (!callbacks?.length) return Promise.resolve(str);
  if (buffer) buffer[0] += str;
  else buffer = [str];
  const resStr = Promise.all(callbacks.map((c) => c({
    phase,
    buffer,
    context
  }))).then((res) => Promise.all(res.filter(Boolean).map((str2) => resolveCallback(str2, phase, false, context, buffer))).then(() => buffer[0]));
  if (preserveCallbacks) return raw(await resStr, callbacks);
  else return resStr;
}, "resolveCallback");

// node_modules/hono/dist/context.js
var TEXT_PLAIN = "text/plain; charset=UTF-8";
var setDefaultContentType = /* @__PURE__ */ __name((contentType, headers) => {
  return {
    "Content-Type": contentType,
    ...headers
  };
}, "setDefaultContentType");
var createResponseInstance = /* @__PURE__ */ __name((body, init) => new Response(body, init), "createResponseInstance");
var Context = class {
  static {
    __name(this, "Context");
  }
  #rawRequest;
  #req;
  /**
  * `.env` can get bindings (environment variables, secrets, KV namespaces, D1 database, R2 bucket etc.) in Cloudflare Workers.
  *
  * @see {@link https://hono.dev/docs/api/context#env}
  *
  * @example
  * ```ts
  * // Environment object for Cloudflare Workers
  * app.get('*', async c => {
  *   const counter = c.env.COUNTER
  * })
  * ```
  */
  env = {};
  #var;
  finalized = false;
  /**
  * `.error` can get the error object from the middleware if the Handler throws an error.
  *
  * @see {@link https://hono.dev/docs/api/context#error}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   await next()
  *   if (c.error) {
  *     // do something...
  *   }
  * })
  * ```
  */
  error;
  #status;
  #executionCtx;
  #res;
  #layout;
  #renderer;
  #notFoundHandler;
  #preparedHeaders;
  #matchResult;
  #path;
  /**
  * Creates an instance of the Context class.
  *
  * @param req - The Request object.
  * @param options - Optional configuration options for the context.
  */
  constructor(req, options) {
    this.#rawRequest = req;
    if (options) {
      this.#executionCtx = options.executionCtx;
      this.env = options.env;
      this.#notFoundHandler = options.notFoundHandler;
      this.#path = options.path;
      this.#matchResult = options.matchResult;
    }
  }
  /**
  * `.req` is the instance of {@link HonoRequest}.
  */
  get req() {
    this.#req ??= new HonoRequest(this.#rawRequest, this.#path, this.#matchResult);
    return this.#req;
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#event}
  * The FetchEvent associated with the current request.
  *
  * @throws Will throw an error if the context does not have a FetchEvent.
  */
  get event() {
    if (this.#executionCtx && "respondWith" in this.#executionCtx) return this.#executionCtx;
    else throw Error("This context has no FetchEvent");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#executionctx}
  * The ExecutionContext associated with the current request.
  *
  * @throws Will throw an error if the context does not have an ExecutionContext.
  */
  get executionCtx() {
    if (this.#executionCtx) return this.#executionCtx;
    else throw Error("This context has no ExecutionContext");
  }
  /**
  * @see {@link https://hono.dev/docs/api/context#res}
  * The Response object for the current request.
  */
  get res() {
    return this.#res ||= createResponseInstance(null, { headers: this.#preparedHeaders ??= new Headers() });
  }
  /**
  * Sets the Response object for the current request.
  *
  * @param _res - The Response object to set.
  */
  set res(_res) {
    if (this.#res && _res) {
      _res = createResponseInstance(_res.body, _res);
      for (const [k, v] of this.#res.headers.entries()) {
        if (k === "content-type") continue;
        if (k === "set-cookie") {
          const cookies = this.#res.headers.getSetCookie();
          _res.headers.delete("set-cookie");
          for (const cookie of cookies) _res.headers.append("set-cookie", cookie);
        } else _res.headers.set(k, v);
      }
    }
    this.#res = _res;
    this.finalized = true;
  }
  /**
  * `.render()` can create a response within a layout.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   return c.render('Hello!')
  * })
  * ```
  */
  render = /* @__PURE__ */ __name((...args) => {
    this.#renderer ??= (content) => this.html(content);
    return this.#renderer(...args);
  }, "render");
  /**
  * Sets the layout for the response.
  *
  * @param layout - The layout to set.
  * @returns The layout function.
  */
  setLayout = /* @__PURE__ */ __name((layout) => this.#layout = layout, "setLayout");
  /**
  * Gets the current layout for the response.
  *
  * @returns The current layout function.
  */
  getLayout = /* @__PURE__ */ __name(() => this.#layout, "getLayout");
  /**
  * `.setRenderer()` can set the layout in the custom middleware.
  *
  * @see {@link https://hono.dev/docs/api/context#render-setrenderer}
  *
  * @example
  * ```tsx
  * app.use('*', async (c, next) => {
  *   c.setRenderer((content) => {
  *     return c.html(
  *       <html>
  *         <body>
  *           <p>{content}</p>
  *         </body>
  *       </html>
  *     )
  *   })
  *   await next()
  * })
  * ```
  */
  setRenderer = /* @__PURE__ */ __name((renderer) => {
    this.#renderer = renderer;
  }, "setRenderer");
  /**
  * `.header()` can set headers.
  *
  * @see {@link https://hono.dev/docs/api/context#header}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *
  *   // Append multiple headers using the append option (e.g. Vary)
  *   c.header('Vary', 'Accept-Encoding', { append: true })
  *   c.header('Vary', 'User-Agent', { append: true })
  *
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  header = /* @__PURE__ */ __name((name, value, options) => {
    if (this.finalized && !this.#res.bodyUsed) this.#res = createResponseInstance(this.#res.body, this.#res);
    const headers = this.#res ? this.#res.headers : this.#preparedHeaders ??= new Headers();
    if (value === void 0) headers.delete(name);
    else if (options?.append) headers.append(name, value);
    else headers.set(name, value);
  }, "header");
  status = /* @__PURE__ */ __name((status) => {
    this.#status = status;
  }, "status");
  /**
  * `.set()` can set the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.use('*', async (c, next) => {
  *   c.set('message', 'Hono is hot!!')
  *   await next()
  * })
  * ```
  */
  set = /* @__PURE__ */ __name((key, value) => {
    this.#var ??= /* @__PURE__ */ new Map();
    this.#var.set(key, value);
  }, "set");
  /**
  * `.get()` can use the value specified by the key.
  *
  * @see {@link https://hono.dev/docs/api/context#set-get}
  *
  * @example
  * ```ts
  * app.get('/', (c) => {
  *   const message = c.get('message')
  *   return c.text(`The message is "${message}"`)
  * })
  * ```
  */
  get = /* @__PURE__ */ __name((key) => {
    return this.#var ? this.#var.get(key) : void 0;
  }, "get");
  /**
  * `.var` can access the value of a variable.
  *
  * @see {@link https://hono.dev/docs/api/context#var}
  *
  * @example
  * ```ts
  * const result = c.var.client.oneMethod()
  * ```
  */
  get var() {
    if (!this.#var) return {};
    return Object.fromEntries(this.#var);
  }
  #newResponse(data, arg, headers) {
    let responseHeaders = this.#res ? new Headers(this.#res.headers) : this.#preparedHeaders;
    if (typeof arg === "object" && arg.headers) {
      responseHeaders ??= new Headers();
      for (const [key, value] of new Headers(arg.headers)) if (key === "set-cookie") responseHeaders.append(key, value);
      else responseHeaders.set(key, value);
    }
    if (headers) {
      if (!responseHeaders) {
        let count = 0;
        for (const k in headers) if (++count > 1 || typeof headers[k] !== "string") {
          responseHeaders = new Headers();
          break;
        }
      }
      if (responseHeaders) for (const k in headers) {
        const v = headers[k];
        if (typeof v === "string") responseHeaders.set(k, v);
        else {
          responseHeaders.delete(k);
          for (const v2 of v) responseHeaders.append(k, v2);
        }
      }
    }
    const status = typeof arg === "number" ? arg : arg?.status ?? this.#status;
    return createResponseInstance(data, {
      status,
      headers: responseHeaders ?? headers
    });
  }
  newResponse = /* @__PURE__ */ __name((...args) => this.#newResponse(...args), "newResponse");
  /**
  * `.body()` can return the HTTP response.
  * You can set headers with `.header()` and set HTTP status code with `.status`.
  * This can also be set in `.text()`, `.json()` and so on.
  *
  * @see {@link https://hono.dev/docs/api/context#body}
  *
  * @example
  * ```ts
  * app.get('/welcome', (c) => {
  *   // Set headers
  *   c.header('X-Message', 'Hello!')
  *   c.header('Content-Type', 'text/plain')
  *   // Set HTTP status code
  *   c.status(201)
  *
  *   // Return the response body
  *   return c.body('Thank you for coming')
  * })
  * ```
  */
  body = /* @__PURE__ */ __name((data, arg, headers) => this.#newResponse(data, arg, headers), "body");
  /**
  * `.text()` can render text as `Content-Type:text/plain`.
  *
  * @see {@link https://hono.dev/docs/api/context#text}
  *
  * @example
  * ```ts
  * app.get('/say', (c) => {
  *   return c.text('Hello!')
  * })
  * ```
  */
  text = /* @__PURE__ */ __name((text, arg, headers) => {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized ? new Response(text) : this.#newResponse(text, arg, setDefaultContentType(TEXT_PLAIN, headers));
  }, "text");
  /**
  * `.json()` can render JSON as `Content-Type:application/json`.
  *
  * @see {@link https://hono.dev/docs/api/context#json}
  *
  * @example
  * ```ts
  * app.get('/api', (c) => {
  *   return c.json({ message: 'Hello!' })
  * })
  * ```
  */
  json = /* @__PURE__ */ __name((object, arg, headers) => {
    return this.#newResponse(JSON.stringify(object), arg, setDefaultContentType("application/json", headers));
  }, "json");
  html = /* @__PURE__ */ __name((html, arg, headers) => {
    const res = /* @__PURE__ */ __name((html2) => this.#newResponse(html2, arg, setDefaultContentType("text/html; charset=UTF-8", headers)), "res");
    return typeof html === "object" ? resolveCallback(html, HtmlEscapedCallbackPhase.Stringify, false, {}).then(res) : res(html);
  }, "html");
  /**
  * `.redirect()` can Redirect, default status code is 302.
  *
  * @see {@link https://hono.dev/docs/api/context#redirect}
  *
  * @example
  * ```ts
  * app.get('/redirect', (c) => {
  *   return c.redirect('/')
  * })
  * app.get('/redirect-permanently', (c) => {
  *   return c.redirect('/', 301)
  * })
  * ```
  */
  redirect = /* @__PURE__ */ __name((location, status) => {
    const locationString = String(location);
    this.header("Location", !/[^\x00-\xFF]/.test(locationString) ? locationString : encodeURI(locationString));
    return this.newResponse(null, status ?? 302);
  }, "redirect");
  /**
  * `.notFound()` can return the Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/context#notfound}
  *
  * @example
  * ```ts
  * app.get('/notfound', (c) => {
  *   return c.notFound()
  * })
  * ```
  */
  notFound = /* @__PURE__ */ __name(() => {
    this.#notFoundHandler ??= () => createResponseInstance();
    return this.#notFoundHandler(this);
  }, "notFound");
};

// node_modules/hono/dist/compose.js
var compose = /* @__PURE__ */ __name((middleware, onError, onNotFound) => {
  return (context, next) => {
    let index = -1;
    return dispatch(0);
    async function dispatch(i) {
      if (i <= index) throw new Error("next() called multiple times");
      index = i;
      let res;
      let isError = false;
      let handler;
      if (middleware[i]) {
        handler = middleware[i][0][0];
        context.req.routeIndex = i;
      } else handler = i === middleware.length && next || void 0;
      if (handler) try {
        res = await handler(context, () => dispatch(i + 1));
      } catch (err) {
        if (err instanceof Error && onError) {
          context.error = err;
          res = await onError(err, context);
          isError = true;
        } else throw err;
      }
      else if (context.finalized === false && onNotFound) res = await onNotFound(context);
      if (res && (context.finalized === false || isError)) context.res = res;
      return context;
    }
    __name(dispatch, "dispatch");
  };
}, "compose");

// node_modules/hono/dist/helper/route/index.js
var matchedRoutes = /* @__PURE__ */ __name((c) => c.req[GET_MATCH_RESULT][0].map(([[, route]]) => route), "matchedRoutes");
var routePath = /* @__PURE__ */ __name((c, index) => matchedRoutes(c).at(index ?? c.req.routeIndex)?.path ?? "", "routePath");

// node_modules/hono/dist/router.js
var METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "patch",
  "query"
];
var MESSAGE_MATCHER_IS_ALREADY_BUILT = "Can not add a route since the matcher is already built.";
var UnsupportedPathError = class extends Error {
  static {
    __name(this, "UnsupportedPathError");
  }
};

// node_modules/hono/dist/utils/constants.js
var COMPOSED_HANDLER = "__COMPOSED_HANDLER";

// node_modules/hono/dist/utils/mount.js
var countTrailingSlashes = /* @__PURE__ */ __name((path) => {
  let index = path.length;
  while (index > 0 && path.charCodeAt(index - 1) === 47) index--;
  return path.length - index;
}, "countTrailingSlashes");
var getPathPrefixLength = /* @__PURE__ */ __name((c, pathPrefix, routePath2) => {
  if (!/[:*]/.test(pathPrefix)) return pathPrefix.length;
  const path = c.req.path;
  const matchResult = c.req[GET_MATCH_RESULT];
  const paramNames = /* @__PURE__ */ new Set();
  let length = 0;
  for (const part of splitRoutingPath(pathPrefix)) {
    if (part[0] === ":" && part.endsWith("}?")) throw new Error(`mount(): Optional regular expression parameters are not supported in "${routePath2}".`);
    const pattern = getPattern(part);
    if (pattern && pattern !== "*") {
      const name = pattern[1];
      if (paramNames.has(name)) throw new Error(`mount(): Duplicate path parameter "${name}" in "${routePath2}".`);
      paramNames.add(name);
    }
    if (pattern && pattern !== "*" && pattern[2] !== true) {
      const value = matchResult.length === 2 ? matchResult[1][matchResult[0][c.req.routeIndex][1][pattern[1]]] : matchResult[0][c.req.routeIndex][1][pattern[1]];
      length += value.length + 1;
    } else if (pattern || part.endsWith("*")) {
      const end = path.indexOf("/", length + 1);
      length = end === -1 ? path.length : end;
    } else length += part.length + 1;
  }
  return length;
}, "getPathPrefixLength");
var createMountedRequest = /* @__PURE__ */ __name((c, pathPrefix, routePath2) => {
  if (/[^/]\*$/.test(routePath2)) throw new Error(`mount(): Wildcard must follow "/" in "${routePath2}".`);
  const prefixLength = getPathPrefixLength(c, pathPrefix, routePath2);
  const path = c.req.path.slice(prefixLength) || "/";
  if (prefixLength > c.req.path.length || path[0] !== "/" || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawUrl = c.req.raw.url;
  if (/^[^/?#]*\/\/[^/?#\\]*[?#\\]/.test(rawUrl)) throw new HTTPException(400, { message: "Invalid mounted path" });
  const rawPathEnd = rawUrl.search(/[?#]/);
  const rawTrailingSlashes = countTrailingSlashes(rawPathEnd === -1 ? rawUrl : rawUrl.slice(0, rawPathEnd));
  if (rawTrailingSlashes > 1 && countTrailingSlashes(c.req.path) === rawTrailingSlashes - 1) throw new HTTPException(400, { message: "Invalid mounted path" });
  const url = new URL(rawUrl);
  url.pathname = path.replace(/[\\\t\n\r]/g, encodeURIComponent);
  if (path.includes("%")) {
  }
  return new Request(url, c.req.raw);
}, "createMountedRequest");

// node_modules/hono/dist/hono-base.js
var notFoundHandler = /* @__PURE__ */ __name((c) => {
  return c.text("404 Not Found", 404);
}, "notFoundHandler");
var errorHandler = /* @__PURE__ */ __name((err, c) => {
  if ("getResponse" in err) {
    const res = err.getResponse();
    return c.newResponse(res.body, res);
  }
  console.error(err);
  return c.text("Internal Server Error", 500);
}, "errorHandler");
var Hono = class Hono2 {
  static {
    __name(this, "Hono");
  }
  get;
  post;
  put;
  delete;
  options;
  patch;
  query;
  all;
  on;
  use;
  router;
  getPath;
  _basePath = "/";
  #path = "/";
  routes = [];
  constructor(options = {}) {
    [...METHODS, "all"].forEach((method) => {
      this[method] = (args1, ...args) => {
        const methodName = method.toUpperCase();
        if (typeof args1 === "string") this.#path = args1;
        else this.#addRoute(methodName, this.#path, args1);
        args.forEach((handler) => {
          this.#addRoute(methodName, this.#path, handler);
        });
        return this;
      };
    });
    this.on = (method, path, ...handlers) => {
      for (const p of [path].flat()) {
        this.#path = p;
        for (const m of [method].flat()) {
          const methodName = m.toUpperCase();
          for (const handler of handlers) this.#addRoute(methodName, this.#path, handler);
        }
      }
      return this;
    };
    this.use = (arg1, ...handlers) => {
      if (typeof arg1 === "string") this.#path = arg1;
      else {
        this.#path = "*";
        handlers.unshift(arg1);
      }
      handlers.forEach((handler) => {
        this.#addRoute("ALL", this.#path, handler);
      });
      return this;
    };
    const { strict, ...optionsWithoutStrict } = options;
    Object.assign(this, optionsWithoutStrict);
    this.getPath = strict ?? true ? options.getPath ?? getPath : getPathNoStrict;
  }
  #clone() {
    const clone = new Hono2({
      router: this.router,
      getPath: this.getPath
    });
    clone.errorHandler = this.errorHandler;
    clone.#notFoundHandler = this.#notFoundHandler;
    clone.routes = this.routes;
    return clone;
  }
  #notFoundHandler = notFoundHandler;
  errorHandler = errorHandler;
  /**
  * `.route()` allows grouping other Hono instance in routes.
  *
  * @see {@link https://hono.dev/docs/api/routing#grouping}
  *
  * @param {string} path - base Path
  * @param {Hono} app - other Hono instance
  * @returns {Hono} routed Hono instance
  *
  * @example
  * ```ts
  * const app = new Hono()
  * const app2 = new Hono()
  *
  * app2.get("/user", (c) => c.text("user"))
  * app.route("/api", app2) // GET /api/user
  * ```
  */
  route(path, app2) {
    const subApp = this.basePath(path);
    app2.routes.map((r) => {
      let handler;
      if (app2.errorHandler === errorHandler) handler = r.handler;
      else {
        handler = /* @__PURE__ */ __name(async (c, next) => (await compose([], app2.errorHandler)(c, () => r.handler(c, next))).res, "handler");
        handler[COMPOSED_HANDLER] = r.handler;
      }
      subApp.#addRoute(r.method, r.path, handler, r.basePath);
    });
    return this;
  }
  /**
  * `.basePath()` allows base paths to be specified.
  *
  * @see {@link https://hono.dev/docs/api/routing#base-path}
  *
  * @param {string} path - base Path
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * const api = new Hono().basePath('/api')
  * ```
  */
  basePath(path) {
    const subApp = this.#clone();
    subApp._basePath = mergePath(this._basePath, path);
    return subApp;
  }
  /**
  * `.onError()` handles an error and returns a customized Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#error-handling}
  *
  * @param {ErrorHandler} handler - request Handler for error
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.onError((err, c) => {
  *   console.error(`${err}`)
  *   return c.text('Custom Error Message', 500)
  * })
  * ```
  */
  onError = /* @__PURE__ */ __name((handler) => {
    this.errorHandler = handler;
    return this;
  }, "onError");
  /**
  * `.notFound()` allows you to customize a Not Found Response.
  *
  * @see {@link https://hono.dev/docs/api/hono#not-found}
  *
  * @param {NotFoundHandler} handler - request handler for not-found
  * @returns {Hono} changed Hono instance
  *
  * @example
  * ```ts
  * app.notFound((c) => {
  *   return c.text('Custom 404 Message', 404)
  * })
  * ```
  */
  notFound = /* @__PURE__ */ __name((handler) => {
    this.#notFoundHandler = handler;
    return this;
  }, "notFound");
  /**
  * `.mount()` allows you to mount applications built with other frameworks into your Hono application.
  *
  * @deprecated Use `mount()` from `hono/mount` instead. `.mount()` will be removed in v5.
  *
  * @see {@link https://hono.dev/docs/api/hono#mount}
  *
  * @param {string} path - base Path
  * @param {Function} applicationHandler - other Request Handler
  * @param {MountOptions} [options] - options of `.mount()`
  * @returns {Hono} mounted Hono instance
  * @throws {Error} If automatic request rewriting encounters duplicate path parameter names or an optional regular expression parameter.
  * @throws {HTTPException} With status 400 if automatic request rewriting cannot safely preserve the routed path.
  *
  * @example
  * ```ts
  * import { Router as IttyRouter } from 'itty-router'
  * import { Hono } from 'hono'
  * // Create itty-router application
  * const ittyRouter = IttyRouter()
  * // GET /itty-router/hello
  * ittyRouter.get('/hello', () => new Response('Hello from itty-router'))
  *
  * const app = new Hono()
  * app.mount('/itty-router', ittyRouter.handle)
  * ```
  *
  * @example
  * ```ts
  * const app = new Hono()
  * // Send the request to another application without modification.
  * app.mount('/app', anotherApp, {
  *   replaceRequest: (req) => req,
  * })
  * ```
  */
  mount(path, applicationHandler, options) {
    let replaceRequest;
    let optionHandler;
    if (options) {
      if (typeof options === "function") optionHandler = options;
      else {
        optionHandler = options.optionHandler;
        if (options.replaceRequest === false) replaceRequest = /* @__PURE__ */ __name((request) => request, "replaceRequest");
        else replaceRequest = options.replaceRequest;
      }
    }
    const getOptions = optionHandler ? (c) => {
      const options2 = optionHandler(c);
      return Array.isArray(options2) ? options2 : [options2];
    } : (c) => {
      let executionContext = void 0;
      try {
        executionContext = c.executionCtx;
      } catch {
      }
      return [c.env, executionContext];
    };
    const defaultReplaceRequest = /* @__PURE__ */ __name((c) => {
      const mountedRoutePath = routePath(c);
      return createMountedRequest(c, mountedRoutePath.replace(/\/?\*$/, ""), mountedRoutePath);
    }, "defaultReplaceRequest");
    const handler = /* @__PURE__ */ __name(async (c, next) => {
      const res = await applicationHandler(replaceRequest ? replaceRequest(c.req.raw) : defaultReplaceRequest(c), ...getOptions(c));
      if (res) return res;
      await next();
    }, "handler");
    this.#addRoute("ALL", mergePath(path, "*"), handler);
    return this;
  }
  #addRoute(method, path, handler, baseRoutePath) {
    path = mergePath(this._basePath, path);
    const r = {
      basePath: baseRoutePath !== void 0 ? mergePath(this._basePath, baseRoutePath) : this._basePath,
      path,
      method,
      handler
    };
    this.router.add(method, path, [handler, r]);
    this.routes.push(r);
  }
  #handleError(err, c) {
    if (err instanceof Error) return this.errorHandler(err, c);
    throw err;
  }
  #dispatch(request, executionCtx, env, method) {
    if (method === "HEAD") return (async () => new Response(null, await this.#dispatch(request, executionCtx, env, "GET")))();
    const path = this.getPath(request, { env });
    const matchResult = this.router.match(method, path);
    const c = new Context(request, {
      path,
      matchResult,
      env,
      executionCtx,
      notFoundHandler: this.#notFoundHandler
    });
    if (matchResult[0].length === 1) {
      let res;
      try {
        res = matchResult[0][0][0][0](c, async () => {
          c.res = await this.#notFoundHandler(c);
        });
      } catch (err) {
        return this.#handleError(err, c);
      }
      return res instanceof Promise ? res.then((resolved) => resolved || (c.finalized ? c.res : this.#notFoundHandler(c))).catch((err) => this.#handleError(err, c)) : res ?? this.#notFoundHandler(c);
    }
    const composed = compose(matchResult[0], this.errorHandler, this.#notFoundHandler);
    return (async () => {
      try {
        const context = await composed(c);
        if (!context.finalized) throw new Error("Context is not finalized. Did you forget to return a Response object or `await next()`?");
        return context.res;
      } catch (err) {
        return this.#handleError(err, c);
      }
    })();
  }
  /**
  * `.fetch()` will be entry point of your app.
  *
  * @see {@link https://hono.dev/docs/api/hono#fetch}
  *
  * @param {Request} request - request Object of request
  * @param {Env} env - env Object
  * @param {ExecutionContext} executionCtx - context of execution
  * @returns {Response | Promise<Response>} response of request
  *
  */
  fetch = /* @__PURE__ */ __name((request, ...rest) => {
    return this.#dispatch(request, rest[1], rest[0], request.method);
  }, "fetch");
  /**
  * `.request()` is a useful method for testing.
  * You can pass a URL or pathname to send a GET request.
  * app will return a Response object.
  * ```ts
  * test('GET /hello is ok', async () => {
  *   const res = await app.request('/hello')
  *   expect(res.status).toBe(200)
  * })
  * ```
  * @see https://hono.dev/docs/api/hono#request
  */
  request = /* @__PURE__ */ __name((input, requestInit, Env, executionCtx) => {
    if (input instanceof Request) return this.fetch(requestInit ? new Request(input, requestInit) : input, Env, executionCtx);
    input = input.toString();
    return this.fetch(new Request(/^https?:\/\//.test(input) ? input : `http://localhost${mergePath("/", input)}`, requestInit), Env, executionCtx);
  }, "request");
  /**
  * `.fire()` automatically adds a global fetch event listener.
  * This can be useful for environments that adhere to the Service Worker API, such as non-ES module Cloudflare Workers.
  * @deprecated
  * Use `fire` from `hono/service-worker` instead.
  * ```ts
  * import { Hono } from 'hono'
  * import { fire } from 'hono/service-worker'
  *
  * const app = new Hono()
  * // ...
  * fire(app)
  * ```
  * @see https://hono.dev/docs/api/hono#fire
  * @see https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API
  * @see https://developers.cloudflare.com/workers/reference/migrate-to-module-workers/
  */
  fire = /* @__PURE__ */ __name(() => {
    addEventListener("fetch", (event) => {
      event.respondWith(this.#dispatch(event.request, event, void 0, event.request.method));
    });
  }, "fire");
};

// node_modules/hono/dist/router/utils.js
var createNullObject = /* @__PURE__ */ __name(() => /* @__PURE__ */ Object.create(null), "createNullObject");

// node_modules/hono/dist/router/reg-exp-router/matcher.js
var emptyParam = [];
function match(method, path) {
  const matchers = this.buildAllMatchers();
  const match2 = /* @__PURE__ */ __name(((method2, path2) => {
    const matcher = matchers[method2] || matchers["ALL"];
    const staticMatch = matcher[2][path2];
    if (staticMatch) return staticMatch;
    const match3 = path2.match(matcher[0]);
    if (!match3) return [[], emptyParam];
    const index = match3.indexOf("", 1);
    return [matcher[1][index], match3];
  }), "match");
  this.match = match2;
  return match2(method, path);
}
__name(match, "match");

// node_modules/hono/dist/router/reg-exp-router/node.js
var LABEL_REG_EXP_STR = "[^/]+";
var ONLY_WILDCARD_REG_EXP_STR = "[^]*";
var TAIL_WILDCARD_REG_EXP_STR = "(?:|/[^]*)";
var PATH_ERROR = /* @__PURE__ */ Symbol();
var regExpMetaChars = /* @__PURE__ */ new Set(".\\+*[^]$()");
function compareKey(a, b) {
  if (a.length === 1) return b.length === 1 ? a < b ? -1 : 1 : -1;
  if (b.length === 1) return 1;
  if (a === "[^]*" || a === "(?:|/[^]*)") return b === "[^]*" ? -1 : 1;
  else if (b === "[^]*" || b === "(?:|/[^]*)") return -1;
  if (a === "[^/]+") return 1;
  else if (b === "[^/]+") return -1;
  return a.length === b.length ? a < b ? -1 : 1 : b.length - a.length;
}
__name(compareKey, "compareKey");
var Node = class Node2 {
  static {
    __name(this, "Node");
  }
  #index;
  #varIndex;
  #children = createNullObject();
  insert(tokens, index, paramMap, context, keys) {
    let node = this;
    for (let i = 0, len = tokens.length; i < len; i++) {
      const token = tokens[i];
      const pattern = token.length === 1 ? token === "*" ? i === len - 1 ? [
        "",
        "",
        ONLY_WILDCARD_REG_EXP_STR
      ] : [
        "",
        "",
        LABEL_REG_EXP_STR
      ] : null : token === "/*" ? [
        "",
        "",
        TAIL_WILDCARD_REG_EXP_STR
      ] : token.match(/^\:([^\{\}]+)(?:\{(.+)\})?$/);
      let nextNode;
      if (pattern) {
        const name = pattern[1];
        let regexpStr = pattern[2] || "[^/]+";
        if (name && pattern[2]) {
          if (new RegExp(regexpStr).test("")) throw PATH_ERROR;
          regexpStr = regexpStr.replace(/^\((?!\?:)(?=[^)]+\)$)/, "(?:");
          if (/\((?!\?:)/.test(regexpStr)) throw PATH_ERROR;
          if (regexpStr.length === 1 && regExpMetaChars.has(regexpStr)) throw PATH_ERROR;
        }
        keys.push(regexpStr);
        nextNode = node.#children[regexpStr];
        if (!nextNode) {
          if (regexpStr !== "[^]*" && regexpStr !== "(?:|/[^]*)") {
            for (const k in node.#children) if ((regexpStr.length > 1 || k.length > 1) && k !== "[^]*" && k !== "(?:|/[^]*)") throw PATH_ERROR;
          }
          nextNode = node.#children[regexpStr] = new Node2();
        }
        if (name !== "") {
          nextNode.#varIndex ??= context.varIndex++;
          paramMap.push([name, nextNode.#varIndex]);
        }
      } else {
        keys.push(token);
        nextNode = node.#children[token];
        if (!nextNode) {
          for (const k in node.#children) if (k.length > 1 && k !== "[^]*" && k !== "(?:|/[^]*)") throw PATH_ERROR;
          nextNode = node.#children[token] = new Node2();
        }
      }
      node = nextNode;
    }
    if (node.#index !== void 0) throw PATH_ERROR;
    node.#index = index;
  }
  buildRegExpStr() {
    const strList = Object.keys(this.#children).sort(compareKey).map((k) => {
      const c = this.#children[k];
      const childStr = c.buildRegExpStr();
      return childStr === "" ? "" : (typeof c.#varIndex === "number" ? `(${k})@${c.#varIndex}` : regExpMetaChars.has(k) ? `\\${k}` : k) + childStr;
    }).filter(Boolean);
    if (typeof this.#index === "number" && this.#index !== -1) strList.unshift(`#${this.#index}`);
    if (strList.length === 0) return "";
    if (strList.length === 1) return strList[0];
    return "(?:" + strList.join("|") + ")";
  }
};

// node_modules/hono/dist/router/reg-exp-router/trie.js
var Trie = class {
  static {
    __name(this, "Trie");
  }
  #context = { varIndex: 0 };
  #root = new Node();
  #index = 0;
  paths = createNullObject();
  insert(path, isStatic) {
    const keys = [];
    if (isStatic) {
      this.#root.insert(path.split(""), -1, [], this.#context, keys);
      this.paths[path] = [
        -1,
        [],
        keys
      ];
      return;
    }
    const paramAssoc = [];
    const groups = [];
    let markedPath = path;
    for (let i = 0; ; ) {
      let replaced = false;
      markedPath = markedPath.replace(/\{(?:\{[\d,]+\}|[^}])+\}/g, (m) => {
        const mark = `@\\${i}`;
        groups[i] = [mark, m];
        i++;
        replaced = true;
        return mark;
      });
      if (!replaced) break;
    }
    const tokens = markedPath.match(/(?::[^\/]+)|(?:\/\*$)|./gs) || [];
    for (let i = groups.length - 1; i >= 0; i--) {
      const [mark] = groups[i];
      for (let j = tokens.length - 1; j >= 0; j--) if (tokens[j].indexOf(mark) !== -1) {
        tokens[j] = tokens[j].replace(mark, groups[i][1]);
        break;
      }
    }
    this.#root.insert(tokens, this.#index, paramAssoc, this.#context, keys);
    this.paths[path] = [
      this.#index++,
      paramAssoc,
      keys
    ];
  }
  buildRegExp() {
    let regexp = this.#root.buildRegExpStr();
    if (regexp === "") return [
      /^$/,
      [],
      []
    ];
    let captureIndex = 0;
    const indexReplacementMap = [];
    const paramReplacementMap = [];
    regexp = regexp.replace(/#(\d+)|@(\d+)|\.\*\$/g, (_, handlerIndex, paramIndex) => {
      if (handlerIndex !== void 0) {
        indexReplacementMap[++captureIndex] = Number(handlerIndex);
        return "$()";
      }
      if (paramIndex !== void 0) {
        paramReplacementMap[Number(paramIndex)] = ++captureIndex;
        return "";
      }
      return "";
    });
    return [
      new RegExp(`^${regexp}`),
      indexReplacementMap,
      paramReplacementMap
    ];
  }
};

// node_modules/hono/dist/router/reg-exp-router/router.js
function endsWithWildcard(keys) {
  const tail = keys[keys.length - 1];
  return tail === "[^]*" || tail === "(?:|/[^]*)";
}
__name(endsWithWildcard, "endsWithWildcard");
function covers(wildcard, target) {
  const last = wildcard.length - 1;
  for (let i = 0; i < last; i++) if (wildcard[i] !== target[i]) return false;
  return wildcard[last] === "[^]*" || target.length === last || target[last] === "/";
}
__name(covers, "covers");
var RegExpRouter = class {
  static {
    __name(this, "RegExpRouter");
  }
  name = "RegExpRouter";
  #handlers;
  #tries;
  constructor() {
    this.#handlers = { ["ALL"]: [] };
    this.#tries = { ["ALL"]: new Trie() };
  }
  #insertPath(method, path) {
    try {
      this.#tries[method].insert(path, !/\*|\/:/.test(path));
    } catch (e) {
      throw e === PATH_ERROR ? new UnsupportedPathError(path) : e;
    }
  }
  add(method, path, handler) {
    const handlers = this.#handlers;
    if (!handlers) throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    const tries = this.#tries;
    if (!handlers[method]) {
      tries[method] = new Trie();
      handlers[method] = [...handlers["ALL"]];
      for (const p in tries["ALL"].paths) this.#insertPath(method, p);
    }
    if (path === "/*") path = "*";
    const methods = method === "ALL" ? Object.keys(handlers) : [method];
    const paths = checkOptionalParameter(path) || [path];
    for (const path2 of paths) for (const m of methods) {
      if (!tries[m].paths[path2]) this.#insertPath(m, path2);
      handlers[m].push([handler, path2]);
    }
  }
  match = match;
  buildAllMatchers() {
    const matchers = createNullObject();
    for (const method of Object.keys(this.#handlers)) matchers[method] = this.#buildMatcher(method);
    this.#handlers = this.#tries = void 0;
    return matchers;
  }
  #buildMatcher(method) {
    const handlers = this.#handlers[method];
    const trie = this.#tries[method];
    const staticMap = createNullObject();
    const handlerData = [];
    const [regexp, indexReplacementMap, paramReplacementMap] = trie.buildRegExp();
    const own = createNullObject();
    const entries = handlers.map(([h, p], i) => {
      (own[p] ??= []).push(i);
      return [h, trie.paths[p][1].reduceRight((map, [key, varIndex]) => {
        map[key] = paramReplacementMap[varIndex];
        return map;
      }, createNullObject())];
    });
    const wildcards = Object.keys(own).filter((p) => endsWithWildcard(trie.paths[p][2]));
    for (const path in trie.paths) {
      const [index, , keys] = trie.paths[path];
      const indexes = [...own[path]];
      for (const p of wildcards) if (p !== path && covers(trie.paths[p][2], keys)) indexes.push(...own[p]);
      const data = indexes.sort((a, b) => a - b).map((i) => entries[i]);
      if (index === -1) {
        const last = Math.max(-1, ...data.flatMap(([, map]) => Object.values(map)));
        staticMap[path] = [data, last === -1 ? emptyParam : path.match(regexp).slice(0, last + 1)];
      } else handlerData[index] = data;
    }
    return [
      regexp,
      indexReplacementMap.map((i) => handlerData[i]),
      staticMap
    ];
  }
};

// node_modules/hono/dist/router/smart-router/router.js
var SmartRouter = class {
  static {
    __name(this, "SmartRouter");
  }
  name = "SmartRouter";
  #routers = [];
  #routes = [];
  constructor(init) {
    this.#routers = init.routers;
  }
  add(method, path, handler) {
    if (!this.#routes) throw new Error(MESSAGE_MATCHER_IS_ALREADY_BUILT);
    this.#routes.push([
      method,
      path,
      handler
    ]);
  }
  match(method, path) {
    if (!this.#routes) throw new Error("Fatal error");
    const routers = this.#routers;
    const routes = this.#routes;
    const len = routers.length;
    let i = 0;
    let res;
    for (; i < len; i++) {
      const router = routers[i];
      try {
        for (let i2 = 0, len2 = routes.length; i2 < len2; i2++) router.add(...routes[i2]);
        res = router.match(method, path);
      } catch (e) {
        if (e instanceof UnsupportedPathError) continue;
        throw e;
      }
      this.match = router.match.bind(router);
      this.#routers = [router];
      this.#routes = void 0;
      break;
    }
    if (i === len) throw new Error("Fatal error");
    this.name = `SmartRouter + ${this.activeRouter.name}`;
    return res;
  }
  get activeRouter() {
    if (this.#routes || this.#routers.length !== 1) throw new Error("No active router has been determined yet.");
    return this.#routers[0];
  }
};

// node_modules/hono/dist/router/trie-router/node.js
var emptyParams = createNullObject();
var order = 0;
var Node3 = class Node4 {
  static {
    __name(this, "Node");
  }
  #methods = [];
  #children = createNullObject();
  #patterns = [];
  #pattern;
  #params = emptyParams;
  insert(method, path, handler) {
    let curNode = this;
    const parts = splitRoutingPath(path);
    const possibleKeys = /* @__PURE__ */ new Set();
    let i = 0;
    for (const p of parts) {
      const nextP = parts[++i];
      const pattern = getPattern(p, nextP) || (nextP === void 0 && p && p.indexOf("*") === p.length - 1 ? p : null);
      const isParam = Array.isArray(pattern);
      const key = isParam ? pattern[0] : pattern || p;
      const child = curNode.#children[key] ||= new Node4();
      if (pattern && !child.#pattern) {
        child.#pattern = pattern;
        curNode.#patterns.push(child);
      }
      curNode = child;
      if (isParam) possibleKeys.add(pattern[1]);
    }
    curNode.#methods.push({ [method]: {
      handler,
      possibleKeys: [...possibleKeys],
      score: ++order
    } });
  }
  #pushHandlerSets(handlerSets, node, method, nodeParams, params) {
    for (let i = 0, len = node.#methods.length; i < len; i++) {
      const m = node.#methods[i];
      const handlerSet = m[method] || m["ALL"];
      if (handlerSet) {
        handlerSet.params = createNullObject();
        handlerSets.push(handlerSet);
        for (let i2 = 0, len2 = handlerSet.possibleKeys.length; i2 < len2; i2++) {
          const key = handlerSet.possibleKeys[i2];
          handlerSet.params[key] = params?.[key] && !i2 ? params[key] : nodeParams[key] ?? params?.[key];
        }
      }
    }
  }
  search(method, path) {
    const handlerSets = [];
    this.#params = emptyParams;
    let curNodes = [this];
    const parts = splitPath(path);
    const curNodesQueue = [];
    const len = parts.length;
    let partOffsets = null;
    for (let i = 0; i < len; i++) {
      const part = parts[i];
      const isLast = i === len - 1;
      const tempNodes = [];
      for (let j = 0, len2 = curNodes.length; j < len2; j++) {
        const node = curNodes[j];
        const nextNode = node.#children[part];
        if (nextNode) {
          nextNode.#params = node.#params;
          if (isLast) {
            if (nextNode.#children["*"]) this.#pushHandlerSets(handlerSets, nextNode.#children["*"], method, node.#params);
            this.#pushHandlerSets(handlerSets, nextNode, method, node.#params);
          } else tempNodes.push(nextNode);
        }
        for (const child of node.#patterns) {
          const pattern = child.#pattern;
          const params = node.#params === emptyParams ? {} : { ...node.#params };
          if (typeof pattern === "string") {
            if (pattern === "*" || part.startsWith(pattern.slice(0, -1))) {
              this.#pushHandlerSets(handlerSets, child, method, node.#params);
              if (pattern === "*") {
                child.#params = params;
                tempNodes.push(child);
              }
            }
            continue;
          }
          const [, name, matcher] = pattern;
          if (!part && matcher === true) continue;
          if (matcher !== true) {
            if (!partOffsets) {
              partOffsets = [];
              let offset = path[0] === "/" ? 1 : 0;
              for (let p = 0; p < len; p++) {
                partOffsets[p] = offset;
                offset += parts[p].length + 1;
              }
            }
            const restPathString = path.slice(partOffsets[i]);
            const m = matcher.exec(restPathString);
            if (m) {
              if (!Object.hasOwn(params, name)) params[name] = m[0];
              this.#pushHandlerSets(handlerSets, child, method, node.#params, params);
              if (m[0].length === restPathString.length && child.#children["*"]) this.#pushHandlerSets(handlerSets, child.#children["*"], method, node.#params, params);
              for (const _ in child.#children) {
                child.#params = params;
                const componentCount = m[0].match(/\//g)?.length ?? 0;
                (curNodesQueue[componentCount] ||= []).push(child);
                break;
              }
              continue;
            }
          }
          if (matcher === true || matcher.test(part)) {
            if (!Object.hasOwn(params, name)) params[name] = part;
            if (isLast) {
              this.#pushHandlerSets(handlerSets, child, method, params, node.#params);
              if (child.#children["*"]) this.#pushHandlerSets(handlerSets, child.#children["*"], method, params, node.#params);
            } else {
              child.#params = params;
              tempNodes.push(child);
            }
          }
        }
      }
      const shifted = curNodesQueue.shift();
      curNodes = shifted ? tempNodes.concat(shifted) : tempNodes;
    }
    if (handlerSets[1]) handlerSets.sort((a, b) => {
      return a.score - b.score;
    });
    return [handlerSets.map(({ handler, params }) => [handler, params])];
  }
};

// node_modules/hono/dist/router/trie-router/router.js
var TrieRouter = class {
  static {
    __name(this, "TrieRouter");
  }
  name = "TrieRouter";
  #node = new Node3();
  add(method, path, handler) {
    for (const result of checkOptionalParameter(path) || [path]) this.#node.insert(method, result, handler);
  }
  match(method, path) {
    return this.#node.search(method, path);
  }
};

// node_modules/hono/dist/hono.js
var Hono3 = class extends Hono {
  static {
    __name(this, "Hono");
  }
  /**
  * Creates an instance of the Hono class.
  *
  * @param options - Optional configuration options for the Hono instance.
  */
  constructor(options = {}) {
    super(options);
    this.router = options.router ?? new SmartRouter({ routers: [new RegExpRouter(), new TrieRouter()] });
  }
};

// node_modules/hono/dist/middleware/cors/index.js
var cors = /* @__PURE__ */ __name((options) => {
  const opts = {
    origin: "*",
    allowMethods: [
      "GET",
      "HEAD",
      "PUT",
      "POST",
      "DELETE",
      "PATCH",
      "QUERY"
    ],
    allowHeaders: [],
    exposeHeaders: [],
    ...options
  };
  const exposeHeadersStr = opts.exposeHeaders?.length ? opts.exposeHeaders.join(",") : void 0;
  const allowHeadersStr = opts.allowHeaders?.length ? opts.allowHeaders.join(",") : void 0;
  const findAllowOrigin = ((optsOrigin) => {
    if (typeof optsOrigin === "string") {
      if (optsOrigin === "*") return () => optsOrigin;
      else return (origin) => optsOrigin === origin ? origin : null;
    } else if (typeof optsOrigin === "function") return optsOrigin;
    else return (origin) => optsOrigin.includes(origin) ? origin : null;
  })(opts.origin);
  const findAllowMethods = ((optsAllowMethods) => {
    if (typeof optsAllowMethods === "function") return async (origin, c) => (await optsAllowMethods(origin, c)).join(",");
    else if (Array.isArray(optsAllowMethods)) {
      const methodsStr = optsAllowMethods.join(",");
      return () => methodsStr;
    } else return () => "";
  })(opts.allowMethods);
  return /* @__PURE__ */ __name(async function cors2(c, next) {
    function set(key, value) {
      c.res.headers.set(key, value);
    }
    __name(set, "set");
    const allowOrigin = await findAllowOrigin(c.req.header("origin") || "", c);
    if (allowOrigin) set("Access-Control-Allow-Origin", allowOrigin);
    if (opts.credentials) set("Access-Control-Allow-Credentials", "true");
    if (exposeHeadersStr) set("Access-Control-Expose-Headers", exposeHeadersStr);
    if (c.req.method === "OPTIONS") {
      if (opts.origin !== "*") c.res.headers.append("Vary", "Origin");
      if (opts.maxAge != null) set("Access-Control-Max-Age", opts.maxAge.toString());
      const allowMethods = await findAllowMethods(c.req.header("origin") || "", c);
      if (allowMethods) set("Access-Control-Allow-Methods", allowMethods);
      let headersStr = allowHeadersStr;
      if (!headersStr) {
        const requestHeaders = c.req.header("Access-Control-Request-Headers");
        if (requestHeaders) headersStr = requestHeaders.split(",").map((h) => h.trim()).join(",");
      }
      if (headersStr) {
        set("Access-Control-Allow-Headers", headersStr);
        c.res.headers.append("Vary", "Access-Control-Request-Headers");
      }
      c.res.headers.delete("Content-Length");
      c.res.headers.delete("Content-Type");
      return new Response(null, {
        headers: c.res.headers,
        status: 204,
        statusText: "No Content"
      });
    }
    await next();
    if (opts.origin !== "*") c.header("Vary", "Origin", { append: true });
  }, "cors");
}, "cors");

// worker/turso.js
var schemaInitialized = false;
var initializedDatabases = /* @__PURE__ */ new Set();
var SCHEMA_VERSION = "v5_user_sessions";
function formatTursoArgs(args = []) {
  return args.map((a) => {
    if (typeof a === "number") {
      return Number.isInteger(a) ? { type: "integer", value: String(a) } : { type: "float", value: a };
    }
    if (typeof a === "boolean") return { type: "integer", value: a ? "1" : "0" };
    if (a === null || a === void 0) return { type: "null" };
    return { type: "text", value: String(a) };
  });
}
__name(formatTursoArgs, "formatTursoArgs");
async function queryTurso(c, sql, args = []) {
  const dbUrl = c?.env?.TURSO_DATABASE_URL || c?.TURSO_DATABASE_URL;
  const authToken = c?.env?.TURSO_AUTH_TOKEN || c?.TURSO_AUTH_TOKEN;
  if (!dbUrl || !authToken) {
    return null;
  }
  const tursoHttpUrl = dbUrl.replace("libsql://", "https://").replace(/\/$/, "") + "/v2/pipeline";
  const typedArgs = formatTursoArgs(args);
  const res = await fetch(tursoHttpUrl, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${authToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      requests: [{ type: "execute", stmt: { sql, args: typedArgs } }]
    }),
    signal: AbortSignal.timeout(6e3)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Turso SQL error (${res.status}): ${err}`);
  }
  const body = await res.json();
  const firstResult = body?.results?.[0];
  if (firstResult?.type === "error") {
    throw new Error(`Turso SQL statement error: ${firstResult.error?.message || "unknown error"} (code: ${firstResult.error?.code})`);
  }
  return firstResult?.response?.result || null;
}
__name(queryTurso, "queryTurso");
async function executeTursoTransaction(c, statements = []) {
  const dbUrl = c?.env?.TURSO_DATABASE_URL || c?.TURSO_DATABASE_URL;
  const authToken = c?.env?.TURSO_AUTH_TOKEN || c?.TURSO_AUTH_TOKEN;
  if (!dbUrl || !authToken) return null;
  if (!Array.isArray(statements) || statements.length === 0) return [];
  const tursoHttpUrl = dbUrl.replace("libsql://", "https://").replace(/\/$/, "") + "/v2/pipeline";
  const requests = [
    { type: "execute", stmt: { sql: "BEGIN TRANSACTION", args: [] } },
    ...statements.map((s) => ({
      type: "execute",
      stmt: {
        sql: typeof s === "string" ? s : s.sql,
        args: formatTursoArgs(s.args || [])
      }
    })),
    { type: "execute", stmt: { sql: "COMMIT", args: [] } }
  ];
  const res = await fetch(tursoHttpUrl, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${authToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(1e4)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Turso transaction HTTP error (${res.status}): ${err}`);
  }
  const body = await res.json();
  const results = Array.isArray(body?.results) ? body.results : [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r?.type === "error" || r?.error) {
      const errDetail = r.error?.message || "statement error";
      try {
        await fetch(tursoHttpUrl, {
          method: "POST",
          headers: { "Authorization": `Bearer ${authToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ requests: [{ type: "execute", stmt: { sql: "ROLLBACK", args: [] } }] }),
          signal: AbortSignal.timeout(3e3)
        });
      } catch (_) {
      }
      throw new Error(`Turso transaction failed at step ${i}: ${errDetail}`);
    }
  }
  return results.slice(1, -1).map((r) => r?.response?.result || null);
}
__name(executeTursoTransaction, "executeTursoTransaction");
async function initTursoSchema(c) {
  const dbUrl = c?.env?.TURSO_DATABASE_URL || c?.TURSO_DATABASE_URL;
  const authToken = c?.env?.TURSO_AUTH_TOKEN || c?.TURSO_AUTH_TOKEN;
  if (!dbUrl || !authToken) return;
  const cacheKey = `${dbUrl}_${SCHEMA_VERSION}`;
  if (initializedDatabases.has(cacheKey)) return;
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT,
      display_name TEXT,
      avatar_url TEXT,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS user_auth_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'shortcut_user',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_uat_user ON user_auth_tokens (user_id)`,
    `CREATE TABLE IF NOT EXISTS revoked_tokens (
      sig TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS auth_exchange_codes (
      code TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      sub TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      state TEXT,
      code_challenge TEXT,
      expires_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS user_study_cards (
      user_id TEXT NOT NULL,
      term_ref TEXT NOT NULL,
      deck_id INTEGER NOT NULL DEFAULT 1,
      state INTEGER NOT NULL DEFAULT 0,
      stability REAL DEFAULT NULL,
      difficulty REAL DEFAULT NULL,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL,
      last_reviewed_at INTEGER,
      custom_sentence TEXT DEFAULT NULL,
      PRIMARY KEY (user_id, term_ref)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_usc_user_due ON user_study_cards (user_id, due_at)`,
    `CREATE TABLE IF NOT EXISTS user_daily_stats (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      reviews INTEGER NOT NULL DEFAULT 0,
      time_ms INTEGER NOT NULL DEFAULT 0,
      again_count INTEGER NOT NULL DEFAULT 0,
      good_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, date)
    )`,
    `CREATE TABLE IF NOT EXISTS user_op_log (
      id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'api-client',
      op_type TEXT NOT NULL DEFAULT 'card_save',
      payload TEXT NOT NULL,
      lease_id TEXT DEFAULT NULL,
      lease_expires_at TEXT DEFAULT NULL,
      ack INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      acked_at TEXT DEFAULT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_uol_user_ack ON user_op_log (user_id, ack, created_at)`,
    // Smart Deduplicated Progress Tracking (References only, zero duplicated strings)
    `CREATE TABLE IF NOT EXISTS user_vocab_progress (
      user_id TEXT NOT NULL,
      vocab_id INTEGER NOT NULL,
      state INTEGER NOT NULL DEFAULT 0,
      stability REAL NOT NULL DEFAULT 0.0,
      difficulty REAL NOT NULL DEFAULT 0.0,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      last_review_at INTEGER,
      due_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, vocab_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_uvp_user_due ON user_vocab_progress (user_id, due_at)`,
    `CREATE TABLE IF NOT EXISTS user_kanji_progress (
      user_id TEXT NOT NULL,
      kanji_char TEXT NOT NULL,
      mastery_flags INTEGER NOT NULL DEFAULT 0,
      accuracy_percent INTEGER DEFAULT 0,
      review_count INTEGER DEFAULT 0,
      last_practiced_at INTEGER,
      PRIMARY KEY (user_id, kanji_char)
    )`,
    `CREATE TABLE IF NOT EXISTS user_known_words (
      user_id TEXT NOT NULL,
      word TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'known',
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, word)
    )`,
    `CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY,
      anki_deck TEXT NOT NULL DEFAULT '',
      learner_level TEXT NOT NULL DEFAULT 'N4',
      prefs_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS user_grammar_progress (
      user_id TEXT NOT NULL,
      point_id TEXT NOT NULL,
      mastery_level INTEGER DEFAULT 0,
      consecutive_correct INTEGER DEFAULT 0,
      last_studied_at INTEGER,
      PRIMARY KEY (user_id, point_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_question_history (
      user_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      total_attempts INTEGER DEFAULT 1,
      correct_count INTEGER DEFAULT 0,
      last_answered_at INTEGER,
      PRIMARY KEY (user_id, question_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_anime_progress (
      user_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      episode_number INTEGER NOT NULL,
      last_position_ms INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      completed INTEGER DEFAULT 0,
      mined_card_count INTEGER DEFAULT 0,
      last_watched_at INTEGER,
      poster_url TEXT DEFAULT '',
      series_title TEXT DEFAULT '',
      title_native TEXT DEFAULT '',
      title_english TEXT DEFAULT '',
      synopsis TEXT DEFAULT '',
      media_type TEXT DEFAULT 'anime',
      cue_hash TEXT DEFAULT '',
      source_url TEXT DEFAULT '',
      PRIMARY KEY (user_id, series_id, episode_number)
    )`,
    `CREATE TABLE IF NOT EXISTS user_episode_cues (
      user_id TEXT NOT NULL,
      cue_hash TEXT NOT NULL,
      title TEXT,
      series TEXT,
      episode_number INTEGER DEFAULT 1,
      episode_key TEXT DEFAULT '',
      site TEXT,
      media_type TEXT,
      cues_json TEXT,
      duration_ms INTEGER DEFAULT 0,
      mined_words_json TEXT,
      known_pct REAL DEFAULT 0.0,
      total_lines INTEGER DEFAULT 0,
      updated_at INTEGER,
      PRIMARY KEY (user_id, cue_hash)
    )`,
    `CREATE TABLE IF NOT EXISTS user_sessions (
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      episode_key TEXT DEFAULT '',
      cue_hash TEXT DEFAULT '',
      series TEXT DEFAULT '',
      title TEXT DEFAULT '',
      site TEXT DEFAULT 'generic',
      media_type TEXT DEFAULT 'anime',
      watch_time_ms INTEGER NOT NULL DEFAULT 0,
      lines_seen INTEGER NOT NULL DEFAULT 0,
      words_mined INTEGER NOT NULL DEFAULT 0,
      gap_words_encountered INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, session_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_progress (
      user_id TEXT NOT NULL,
      manga_id TEXT NOT NULL,
      chapter_number REAL NOT NULL,
      page_number INTEGER NOT NULL DEFAULT 1,
      completed INTEGER DEFAULT 0,
      mined_card_count INTEGER DEFAULT 0,
      last_read_at INTEGER,
      bubble_display TEXT DEFAULT 'show',
      PRIMARY KEY (user_id, manga_id, chapter_number)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_books (
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      title TEXT NOT NULL,
      filename TEXT NOT NULL,
      file_type TEXT NOT NULL DEFAULT 'pdf',
      size INTEGER NOT NULL DEFAULT 0,
      total_pages INTEGER NOT NULL DEFAULT 1,
      uploaded_at INTEGER NOT NULL,
      file_data TEXT,
      cover_url TEXT DEFAULT '',
      PRIMARY KEY (user_id, book_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_annotations (
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, book_id, page_number)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_library_state (
      user_id TEXT NOT NULL PRIMARY KEY,
      folders_json TEXT NOT NULL DEFAULT '[]',
      bookmarks_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_ocr_pages (
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      bubbles_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, book_id, page_number)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_chunks (
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      chunk_data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      generation_id TEXT DEFAULT '',
      chunk_hash TEXT DEFAULT '',
      PRIMARY KEY (user_id, book_id, chunk_index)
    )`,
    `CREATE TABLE IF NOT EXISTS user_manga_upload_manifests (
      user_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      generation_id TEXT NOT NULL,
      total_bytes INTEGER NOT NULL,
      chunk_size INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL,
      file_hash TEXT NOT NULL,
      chunk_hashes TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'uploading',
      created_at INTEGER NOT NULL,
      verified_at INTEGER,
      PRIMARY KEY (user_id, book_id, generation_id)
    )`,
    `CREATE TABLE IF NOT EXISTS user_anki_links (
      user_id TEXT NOT NULL,
      anki_card_id INTEGER NOT NULL,
      item_type TEXT NOT NULL,
      item_ref_id TEXT NOT NULL,
      sync_status TEXT NOT NULL,
      last_synced_at INTEGER,
      PRIMARY KEY (user_id, anki_card_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_ual_user_item ON user_anki_links (user_id, item_type, item_ref_id)`,
    `CREATE TABLE IF NOT EXISTS user_daily_activity (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      cards_reviewed INTEGER NOT NULL DEFAULT 0,
      minutes_studied REAL NOT NULL DEFAULT 0.0,
      cards_mined INTEGER NOT NULL DEFAULT 0,
      again_count INTEGER NOT NULL DEFAULT 0,
      good_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, date)
    )`,
    `CREATE TABLE IF NOT EXISTS user_sync_events (
      user_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      result_json TEXT DEFAULT NULL,
      PRIMARY KEY (user_id, event_id)
    )`
  ];
  const tursoHttpUrl = dbUrl.replace("libsql://", "https://").replace(/\/$/, "") + "/v2/pipeline";
  try {
    const res = await fetch(tursoHttpUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${authToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        requests: statements.map((sql) => ({ type: "execute", stmt: { sql, args: [] } }))
      }),
      signal: AbortSignal.timeout(1e4)
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      const results = Array.isArray(data?.results) ? data.results : Array.isArray(data) ? data : [];
      const hasErrors = results.some((r) => r?.type === "error" || r?.error);
      if (!hasErrors) {
        try {
          await queryTurso(c, `ALTER TABLE user_op_log ADD COLUMN error TEXT NOT NULL DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN poster_url TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN series_title TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN synopsis TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN media_type TEXT DEFAULT 'anime'`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN title_native TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN title_english TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN cue_hash TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_anime_progress ADD COLUMN source_url TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_manga_books ADD COLUMN cover_url TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_manga_chunks ADD COLUMN generation_id TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_manga_chunks ADD COLUMN chunk_hash TEXT DEFAULT ''`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_manga_progress ADD COLUMN bubble_display TEXT DEFAULT 'show'`);
        } catch (_) {
        }
        try {
          await queryTurso(c, `ALTER TABLE user_episode_cues ADD COLUMN grammar_points_json TEXT DEFAULT '[]'`);
        } catch (_) {
        }
        initializedDatabases.add(cacheKey);
        schemaInitialized = true;
        return;
      }
    }
  } catch (_) {
  }
  let allSucceeded = true;
  for (const sql of statements) {
    try {
      const qRes = await queryTurso(c, sql);
      if (!qRes) allSucceeded = false;
    } catch (err) {
      allSucceeded = false;
      console.warn("[Turso] Schema init warning:", err.message);
    }
  }
  try {
    await queryTurso(c, `ALTER TABLE user_op_log ADD COLUMN error TEXT NOT NULL DEFAULT ''`);
  } catch (_) {
  }
  if (allSucceeded) {
    initializedDatabases.add(cacheKey);
    schemaInitialized = true;
  }
}
__name(initTursoSchema, "initTursoSchema");

// worker/auth.js
var authApp = new Hono3();
var DEFAULT_JWT_SECRET = "kiroku-edge-development-secret-change-in-production";
var TOKEN_TTL_MS = 30 * 86400 * 1e3;
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
__name(timingSafeEqual, "timingSafeEqual");
var userTokens = /* @__PURE__ */ new Map();
var tokenToUser = /* @__PURE__ */ new Map();
var revokedTokens = /* @__PURE__ */ new Map();
var authCodes = /* @__PURE__ */ new Map();
async function revokeToken(token, env) {
  if (!token || typeof token !== "string") return;
  const parts = token.split(".");
  if (parts.length !== 3) return;
  const sig = parts[2];
  let exp = Math.floor(Date.now() / 1e3) + 604800;
  try {
    const payload = JSON.parse(base64UrlDecode(parts[1]));
    if (payload.exp) exp = payload.exp;
  } catch (_) {
  }
  revokedTokens.set(sig, exp);
  if (env?.USER_TOKENS_KV) {
    try {
      await env.USER_TOKENS_KV.put(`revoked:${sig}`, "1", { expiration: exp });
    } catch (_) {
    }
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      await queryTurso(env, `
        INSERT INTO revoked_tokens (sig, expires_at)
        VALUES (?, ?)
        ON CONFLICT (sig) DO UPDATE SET expires_at = excluded.expires_at
      `, [sig, exp]);
    } catch (_) {
    }
  }
}
__name(revokeToken, "revokeToken");
async function revokeShortcutToken(token, env) {
  if (!token || typeof token !== "string") return;
  const userRecord = tokenToUser.get(token);
  tokenToUser.delete(token);
  if (userRecord?.sub) {
    userTokens.delete(userRecord.sub);
  }
  if (env?.USER_TOKENS_KV) {
    try {
      const userId = await env.USER_TOKENS_KV.get(`token:${token}`);
      if (userId) {
        await env.USER_TOKENS_KV.delete(`user:${userId}`);
      }
      await env.USER_TOKENS_KV.delete(`token:${token}`);
    } catch (_) {
    }
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      await queryTurso(env, `DELETE FROM user_auth_tokens WHERE token = ?`, [token]);
    } catch (_) {
    }
  }
}
__name(revokeShortcutToken, "revokeShortcutToken");
async function isTokenRevoked(token, env) {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const sig = parts[2];
  const nowSec = Math.floor(Date.now() / 1e3);
  const memExp = revokedTokens.get(sig);
  if (memExp) {
    if (nowSec < memExp) return true;
    revokedTokens.delete(sig);
  }
  if (env?.USER_TOKENS_KV) {
    try {
      const val = await env.USER_TOKENS_KV.get(`revoked:${sig}`);
      if (val) return true;
    } catch (_) {
    }
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      const row = await queryTurso(env, `SELECT expires_at FROM revoked_tokens WHERE sig = ?`, [sig]);
      if (row?.rows?.length > 0) {
        const expVal = Number(row.rows[0][0]?.value ?? row.rows[0][0]);
        if (expVal > nowSec) {
          revokedTokens.set(sig, expVal);
          return true;
        } else {
          await queryTurso(env, `DELETE FROM revoked_tokens WHERE sig = ?`, [sig]).catch(() => {
          });
        }
      }
    } catch (_) {
    }
  }
  return false;
}
__name(isTokenRevoked, "isTokenRevoked");
function generateCryptoToken() {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 24; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `krk_live_${hex}`;
}
__name(generateCryptoToken, "generateCryptoToken");
async function getUserToken(userId, env) {
  if (!userId) return null;
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  if (env?.USER_TOKENS_KV) {
    const existing = await env.USER_TOKENS_KV.get(`user:${userId}`);
    if (existing) return existing;
    const newToken = generateCryptoToken();
    await env.USER_TOKENS_KV.put(`user:${userId}`, newToken, { expirationTtl: 30 * 86400 });
    await env.USER_TOKENS_KV.put(`token:${newToken}`, userId, { expirationTtl: 30 * 86400 });
    return newToken;
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      const existingRes = await queryTurso(env, `
        SELECT token, expires_at FROM user_auth_tokens
        WHERE user_id = ? AND role = 'shortcut_user'
        ORDER BY created_at DESC LIMIT 1
      `, [userId]);
      if (existingRes?.rows?.length > 0) {
        const tok = existingRes.rows[0][0]?.value ?? existingRes.rows[0][0];
        const exp = Number(existingRes.rows[0][1]?.value ?? existingRes.rows[0][1]);
        if (tok && exp > now) {
          tokenToUser.set(tok, { sub: userId, role: "shortcut_user", expiresAt: exp });
          return tok;
        }
      }
      const newToken = generateCryptoToken();
      await queryTurso(env, `
        INSERT INTO user_auth_tokens (token, user_id, role, created_at, expires_at)
        VALUES (?, ?, 'shortcut_user', ?, ?)
      `, [newToken, userId, now, expiresAt]);
      userTokens.set(userId, { token: newToken, createdAt: now, expiresAt });
      tokenToUser.set(newToken, { sub: userId, role: "shortcut_user", expiresAt });
      return newToken;
    } catch (_) {
    }
  }
  let record = userTokens.get(userId);
  if (!record || record.expiresAt && now > record.expiresAt) {
    const token = generateCryptoToken();
    record = { token, createdAt: now, expiresAt };
    userTokens.set(userId, record);
    tokenToUser.set(token, { sub: userId, role: "shortcut_user", expiresAt });
  }
  return record.token;
}
__name(getUserToken, "getUserToken");
async function regenerateUserToken(userId, env) {
  if (!userId) return null;
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  const newToken = generateCryptoToken();
  if (env?.USER_TOKENS_KV) {
    const oldToken = await env.USER_TOKENS_KV.get(`user:${userId}`);
    if (oldToken) {
      await env.USER_TOKENS_KV.delete(`token:${oldToken}`);
    }
    await env.USER_TOKENS_KV.put(`user:${userId}`, newToken, { expirationTtl: 30 * 86400 });
    await env.USER_TOKENS_KV.put(`token:${newToken}`, userId, { expirationTtl: 30 * 86400 });
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      await queryTurso(env, `DELETE FROM user_auth_tokens WHERE user_id = ? AND role = 'shortcut_user'`, [userId]);
      await queryTurso(env, `
        INSERT INTO user_auth_tokens (token, user_id, role, created_at, expires_at)
        VALUES (?, ?, 'shortcut_user', ?, ?)
      `, [newToken, userId, now, expiresAt]);
    } catch (_) {
    }
  }
  const oldRecord = userTokens.get(userId);
  if (oldRecord) {
    tokenToUser.delete(oldRecord.token);
  }
  userTokens.set(userId, { token: newToken, createdAt: now, expiresAt });
  tokenToUser.set(newToken, { sub: userId, role: "shortcut_user", expiresAt });
  return newToken;
}
__name(regenerateUserToken, "regenerateUserToken");
async function verifyUserToken(token, env) {
  if (!token || typeof token !== "string" || !token.startsWith("krk_live_")) return null;
  const now = Date.now();
  const memRecord = tokenToUser.get(token);
  if (memRecord) {
    if (memRecord.expiresAt && now > memRecord.expiresAt) {
      tokenToUser.delete(token);
      return null;
    }
    return { sub: memRecord.sub, role: memRecord.role || "shortcut_user" };
  }
  if (env?.USER_TOKENS_KV) {
    const userId = await env.USER_TOKENS_KV.get(`token:${token}`);
    if (userId) {
      return { sub: userId, role: "shortcut_user" };
    }
    return null;
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      const res = await queryTurso(env, `SELECT user_id, role, expires_at FROM user_auth_tokens WHERE token = ?`, [token]);
      if (res?.rows?.length > 0) {
        const userId = res.rows[0][0]?.value ?? res.rows[0][0];
        const role = (res.rows[0][1]?.value ?? res.rows[0][1]) || "shortcut_user";
        const expiresAt = Number(res.rows[0][2]?.value ?? res.rows[0][2]);
        if (expiresAt && now > expiresAt) {
          await queryTurso(env, `DELETE FROM user_auth_tokens WHERE token = ?`, [token]).catch(() => {
          });
          return null;
        }
        tokenToUser.set(token, { sub: userId, role, expiresAt });
        return { sub: userId, role };
      }
    } catch (_) {
    }
  }
  return null;
}
__name(verifyUserToken, "verifyUserToken");
async function storeAuthCode(code, data, env) {
  const now = Date.now();
  const expiresAt = data?.expiresAt ? Math.min(data.expiresAt, now + 6e4) : now + 6e4;
  const codeData = { ...data, expiresAt };
  authCodes.set(code, codeData);
  if (env?.USER_TOKENS_KV) {
    try {
      await env.USER_TOKENS_KV.put(`code:${code}`, JSON.stringify(codeData), { expirationTtl: 120 });
    } catch (_) {
    }
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      await queryTurso(env, `
        INSERT INTO auth_exchange_codes (code, token, sub, email, name, state, code_challenge, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [code, codeData.token, codeData.sub, codeData.email || "", codeData.name || "", codeData.state || "", codeData.code_challenge || "", codeData.expiresAt]);
    } catch (_) {
    }
  }
}
__name(storeAuthCode, "storeAuthCode");
async function consumeAuthCode(code, env) {
  const now = Date.now();
  let record = authCodes.get(code);
  if (record) {
    authCodes.delete(code);
    if (!record.expiresAt || now > record.expiresAt) return null;
    return record;
  }
  if (env?.USER_TOKENS_KV) {
    try {
      const raw2 = await env.USER_TOKENS_KV.get(`code:${code}`);
      if (raw2) {
        await env.USER_TOKENS_KV.delete(`code:${code}`);
        const parsed = JSON.parse(raw2);
        if (now <= parsed.expiresAt) return parsed;
      }
    } catch (_) {
    }
  }
  if (env?.TURSO_DATABASE_URL && env?.TURSO_AUTH_TOKEN) {
    try {
      const res = await queryTurso(env, `DELETE FROM auth_exchange_codes WHERE code = ? RETURNING token, sub, email, name, state, code_challenge, expires_at`, [code]);
      if (res?.rows?.length > 0) {
        const r = res.rows[0];
        const expiresAt = Number(r[6]?.value ?? r[6]);
        if (now > expiresAt) return null;
        return {
          token: r[0]?.value ?? r[0],
          sub: r[1]?.value ?? r[1],
          email: r[2]?.value ?? r[2],
          name: r[3]?.value ?? r[3],
          state: r[4]?.value ?? r[4],
          code_challenge: r[5]?.value ?? r[5],
          expiresAt
        };
      }
    } catch (_) {
    }
  }
  return null;
}
__name(consumeAuthCode, "consumeAuthCode");
function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
__name(base64UrlEncode, "base64UrlEncode");
function base64UrlDecode(str) {
  let m = str.replace(/-/g, "+").replace(/_/g, "/");
  while (m.length % 4) m += "=";
  const binary = atob(m);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}
__name(base64UrlDecode, "base64UrlDecode");
function packOAuthState(csrfToken, payload = {}) {
  const meta = base64UrlEncode(JSON.stringify(payload));
  return `${csrfToken}.${meta}`;
}
__name(packOAuthState, "packOAuthState");
function unpackOAuthState(stateStr) {
  if (!stateStr) return { csrfToken: "", meta: {} };
  const dotIdx = stateStr.indexOf(".");
  if (dotIdx === -1) {
    return { csrfToken: stateStr, meta: {} };
  }
  const csrfToken = stateStr.slice(0, dotIdx);
  const metaStr = stateStr.slice(dotIdx + 1);
  try {
    const meta = JSON.parse(base64UrlDecode(metaStr));
    return { csrfToken, meta: meta && typeof meta === "object" ? meta : {} };
  } catch (_) {
    return { csrfToken, meta: {} };
  }
}
__name(unpackOAuthState, "unpackOAuthState");
async function hmacSha256(data, secret) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
    const bytes = new Uint8Array(signature);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  } catch (_) {
    return "";
  }
}
__name(hmacSha256, "hmacSha256");
function renderExtensionAuthLandingHtml({ redirectUrl, jwtToken, authCode, desktopState, profile }) {
  const safeProfile = profile || {};
  const safeEmail = String(safeProfile.email || safeProfile.name || safeProfile.login || "Learner").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const redirectTargetStr = redirectUrl.toString();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Kiroku Note \u2014 Authentication Complete</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: #0E0D0C;
      color: #F0ECE3;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 20px;
    }
    .auth-card {
      background: #1A1917;
      border: 2px solid #32302C;
      box-shadow: 6px 6px 0 #000000;
      padding: 32px;
      max-width: 420px;
      width: 100%;
      text-align: center;
      border-radius: 4px;
    }
    .badge {
      display: inline-block;
      font-family: monospace;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      background: #4EBB7B;
      color: #0B0A09;
      padding: 4px 8px;
      border-radius: 2px;
      margin-bottom: 16px;
    }
    .title {
      font-size: 20px;
      font-weight: 800;
      margin-bottom: 8px;
    }
    .email-label {
      font-size: 14px;
      color: #C9C3B8;
      margin-bottom: 20px;
    }
    .status-text {
      font-size: 13px;
      color: #8E8A81;
      margin-bottom: 24px;
      line-height: 1.5;
    }
    .btn {
      display: inline-block;
      background: #D94B38;
      color: #FFFFFF;
      font-weight: 700;
      font-size: 14px;
      padding: 10px 24px;
      border: 2px solid #000000;
      box-shadow: 3px 3px 0 #000000;
      text-decoration: none;
      cursor: pointer;
      border-radius: 2px;
      transition: transform 0.1s ease;
    }
    .btn:hover {
      background: #E55A47;
      transform: translate(-1px, -1px);
    }
  </style>
</head>
<body>
  <div class="auth-card">
    <div class="badge">Connected</div>
    <h1 class="title">Sign-In Complete</h1>
    <p class="email-label">Logged in as <strong>${safeEmail}</strong></p>
    <p class="status-text" id="status-detail">Syncing credentials to your Kiroku Note extension\u2026 This window will close automatically.</p>
    <a href="${redirectTargetStr}" class="btn" id="return-btn">Return to Extension</a>
  </div>
  <script>
    (function() {
      const extId = "chnnchfpjephcpgamfkjnfobfnjabika";
      const payload = {
        type: "KIROKU_AUTH_SUCCESS",
        token: ${JSON.stringify(jwtToken)},
        code: ${JSON.stringify(authCode)},
        state: ${JSON.stringify(desktopState)},
        user: {
          id: ${JSON.stringify(String(safeProfile.id || ""))},
          email: ${JSON.stringify(safeProfile.email || "")},
          name: ${JSON.stringify(safeProfile.name || safeProfile.login || "Learner")}
        }
      };

      // 1. Dispatch custom event for content scripts running on workers.dev
      window.dispatchEvent(new CustomEvent('kiroku:auth-complete', { detail: payload }));

      // 2. LocalStorage sync for extension content script to read immediately
      try {
        localStorage.setItem('kiroku_auth_token', payload.token);
        localStorage.setItem('kiroku_extension_sync_token', payload.token);
        localStorage.setItem('kiroku_auth_session', JSON.stringify({ token: payload.token, user: payload.user }));
      } catch (_) {}

      // 3. Direct external runtime messaging to extension background service worker
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        try {
          chrome.runtime.sendMessage(extId, payload, function(response) {
            const detail = document.getElementById('status-detail');
            if (detail) detail.textContent = 'Extension connected! Closing window\u2026';
            setTimeout(function() {
              window.close();
            }, 800);
          });
        } catch (_) {}
      }

      // 4. Fallback navigation
      const returnBtn = document.getElementById('return-btn');
      if (returnBtn) {
        returnBtn.addEventListener('click', function(e) {
          try {
            window.location.replace(${JSON.stringify(redirectTargetStr)});
          } catch (_) {}
        });
      }
    })();
  <\/script>
</body>
</html>`;
}
__name(renderExtensionAuthLandingHtml, "renderExtensionAuthLandingHtml");
async function signJwt(payload, secret = DEFAULT_JWT_SECRET) {
  const now = Math.floor(Date.now() / 1e3);
  const fullPayload = {
    iss: "kiroku-auth",
    aud: "kiroku-app",
    iat: now,
    exp: now + 7 * 86400,
    ...payload
  };
  const header = { alg: "HS256", typ: "JWT" };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const data = `${encodedHeader}.${encodedPayload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  const sigBytes = new Uint8Array(signature);
  let sigBinary = "";
  for (let i = 0; i < sigBytes.length; i++) {
    sigBinary += String.fromCharCode(sigBytes[i]);
  }
  const encodedSignature = btoa(sigBinary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${data}.${encodedSignature}`;
}
__name(signJwt, "signJwt");
async function verifyJwt(token, secret = DEFAULT_JWT_SECRET) {
  try {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const data = `${encodedHeader}.${encodedPayload}`;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    let sigStr = encodedSignature.replace(/-/g, "+").replace(/_/g, "/");
    while (sigStr.length % 4) sigStr += "=";
    const sigBinary = atob(sigStr);
    const sigBytes = new Uint8Array(sigBinary.length);
    for (let i = 0; i < sigBinary.length; i++) {
      sigBytes[i] = sigBinary.charCodeAt(i);
    }
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(data));
    if (!valid) return null;
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    const now = Math.floor(Date.now() / 1e3);
    if (!payload.exp || typeof payload.exp !== "number" || now >= payload.exp) {
      return null;
    }
    if (payload.iat && typeof payload.iat === "number" && payload.iat > now + 300) {
      return null;
    }
    if (payload.nbf && typeof payload.nbf === "number" && payload.nbf > now + 300) {
      return null;
    }
    if (payload.iss && payload.iss !== "kiroku-auth") {
      return null;
    }
    if (payload.aud && payload.aud !== "kiroku-app") {
      return null;
    }
    return payload;
  } catch (err) {
    return null;
  }
}
__name(verifyJwt, "verifyJwt");
function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx > -1) {
      const key = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}
__name(parseCookies, "parseCookies");
async function authenticateRequest(c) {
  const isDev = c.env?.ENVIRONMENT !== "production";
  let secret = c.env?.JWT_SECRET;
  if (!secret && isDev) {
    secret = DEFAULT_JWT_SECRET;
  }
  if (!isDev && (!secret || secret === DEFAULT_JWT_SECRET)) {
    secret = null;
  }
  const apiKey = c.env?.CLOUD_QUEUE_API_KEY || c.env?.SUBMIT_TOKEN || c.env?.PHONE_SECRET || "";
  const cookieHeader = c.req.header("Cookie") || "";
  const authHeader = c.req.header("Authorization") || "";
  if (c.env?.ENVIRONMENT === "development" && !cookieHeader && !authHeader) {
    return {
      authenticated: true,
      user: { sub: "dev_user", name: "Developer", role: "user" },
      source: "dev_mock"
    };
  }
  const cookies = parseCookies(cookieHeader);
  if (cookies.session && secret) {
    if (!await isTokenRevoked(cookies.session, c.env)) {
      const verified = await verifyJwt(cookies.session, secret);
      if (verified) {
        return { authenticated: true, user: verified, source: "cookie" };
      }
    }
  }
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (apiKey && timingSafeEqual(token, apiKey)) {
      return {
        authenticated: true,
        user: { sub: "api-client", role: "service", is_service: true },
        source: "api_key"
      };
    }
    if (token.startsWith("krk_live_")) {
      const user = await verifyUserToken(token, c.env);
      if (user) {
        return { authenticated: true, user, source: "shortcut_token" };
      }
      return { authenticated: false };
    }
    if (secret) {
      if (!await isTokenRevoked(token, c.env)) {
        const verified = await verifyJwt(token, secret);
        if (verified) {
          return { authenticated: true, user: verified, source: "bearer_jwt" };
        }
      }
    }
  }
  return { authenticated: false };
}
__name(authenticateRequest, "authenticateRequest");
var KNOWN_EXTENSION_IDS = /* @__PURE__ */ new Set([
  "chnnchfpjephcpgamfkjnfobfnjabika"
]);
function isAllowedOrigin(origin, env = null) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "chrome-extension:") {
      const allowed = new Set(KNOWN_EXTENSION_IDS);
      if (env?.ALLOWED_EXTENSION_IDS) {
        env.ALLOWED_EXTENSION_IDS.split(",").forEach((id) => allowed.add(id.trim()));
      }
      return allowed.has(parsed.hostname) || /^[a-p]{32}$/.test(parsed.hostname);
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return true;
    if (host === "kiroku.app" || host.endsWith(".kiroku.app")) return true;
    if (host === "kirokunote.pages.dev" || host.endsWith(".kirokunote.pages.dev")) return true;
    if (/^kiroku-note(?:\.[a-z0-9_-]+)?\.workers\.dev$/i.test(host)) return true;
    if (env?.ALLOWED_ORIGINS) {
      const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim().toLowerCase());
      if (allowed.includes(host) || allowed.includes(origin.toLowerCase())) return true;
    }
    if (env?.WORKER_HOST && host === env.WORKER_HOST.toLowerCase()) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
__name(isAllowedOrigin, "isAllowedOrigin");
function isAllowedRedirect(redirectUri, env = null) {
  if (!redirectUri) return false;
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === "chrome-extension:") {
      const allowed = new Set(KNOWN_EXTENSION_IDS);
      if (env?.ALLOWED_EXTENSION_IDS) {
        env.ALLOWED_EXTENSION_IDS.split(",").forEach((id) => allowed.add(id.trim()));
      }
      const isAllowedExt = allowed.has(parsed.hostname) || /^[a-p]{32}$/.test(parsed.hostname);
      return isAllowedExt && parsed.pathname === "/auth.html";
    }
    if (parsed.protocol === "https:" && parsed.hostname.endsWith(".chromiumapp.org")) {
      const extId = parsed.hostname.replace(".chromiumapp.org", "");
      const allowed = new Set(KNOWN_EXTENSION_IDS);
      if (env?.ALLOWED_EXTENSION_IDS) {
        env.ALLOWED_EXTENSION_IDS.split(",").forEach((id) => allowed.add(id.trim()));
      }
      return allowed.has(extId) || /^[a-p]{32}$/.test(extId);
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "localhost" || host === "127.0.0.1";
    const isAllowedPath = parsed.pathname === "/auth/callback" || parsed.pathname === "/";
    const port = parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : 80;
    const isValidPort = !isNaN(port) && port >= 1 && port <= 65535;
    return isLoopback && isAllowedPath && (parsed.protocol === "http:" || parsed.protocol === "https:") && isValidPort;
  } catch {
    return false;
  }
}
__name(isAllowedRedirect, "isAllowedRedirect");
function generateOAuthState() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}
__name(generateOAuthState, "generateOAuthState");
var handleGuestLogin = /* @__PURE__ */ __name(async (c) => {
  const isDev = c.env?.ENVIRONMENT !== "production";
  const secret = c.env?.JWT_SECRET || (isDev ? DEFAULT_JWT_SECRET : null);
  if (!secret || !isDev && secret === DEFAULT_JWT_SECRET) {
    return c.json({ error: "Server misconfiguration", message: "JWT_SECRET is required" }, 500);
  }
  const guestId = "guest_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const token = await signJwt({
    sub: guestId,
    name: "Guest Learner",
    provider: "guest",
    role: "guest",
    exp: Math.floor(Date.now() / 1e3) + 86400 * 30
    // 30 days
  }, secret);
  c.header("Set-Cookie", `session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${86400 * 30}`);
  const wantsJson = c.req.method === "POST" || c.req.query("format") === "json" || c.req.header("Accept") && c.req.header("Accept").includes("application/json");
  if (wantsJson) {
    return c.json({
      ok: true,
      token,
      user: {
        id: guestId,
        sub: guestId,
        name: "Guest Learner",
        provider: "guest",
        role: "guest"
      }
    });
  }
  return c.redirect("/?login=guest_success");
}, "handleGuestLogin");
authApp.get("/auth/guest", handleGuestLogin);
authApp.post("/auth/guest", handleGuestLogin);
authApp.get("/auth/google", async (c) => {
  const clientId = c.env?.GOOGLE_CLIENT_ID || "";
  const url = new URL(c.req.url);
  if (!isAllowedOrigin(url.origin, c.env)) {
    return c.text("Forbidden: Untrusted OAuth origin", 403);
  }
  const redirectUri = `${url.origin}/auth/callback/google`;
  if (!clientId) {
    if (c.env?.ENVIRONMENT !== "development") {
      return c.json({ error: "OAuth is not configured on this server" }, 503);
    }
    const devSecret = c.env?.JWT_SECRET || DEFAULT_JWT_SECRET;
    const devToken = await signJwt({ sub: "cloud_learner", name: "Kiroku Learner", provider: "google_fallback", exp: Math.floor(Date.now() / 1e3) + 7 * 86400 }, devSecret);
    c.header("Set-Cookie", `session=${devToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`);
    return c.redirect("/?login=success");
  }
  const csrf = generateOAuthState();
  const secret = c.env?.JWT_SECRET || (c.env?.ENVIRONMENT !== "production" ? DEFAULT_JWT_SECRET : "kiroku_auth_state_sec");
  const sig = await hmacSha256(csrf, secret);
  const redirectParam = c.req.query("redirect");
  const desktopState = c.req.query("state") || c.req.query("desktop_state");
  const meta = { sig };
  if (redirectParam && isAllowedRedirect(redirectParam, c.env)) {
    meta.redirect = redirectParam;
  }
  if (desktopState) {
    meta.desktopState = desktopState;
  }
  const state = packOAuthState(csrf, meta);
  const isHttps = url.protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  c.header("Set-Cookie", `oauth_state=${csrf}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=600`);
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=openid%20email%20profile&access_type=online&state=${encodeURIComponent(state)}`;
  return c.redirect(authUrl);
});
authApp.get("/auth/github", async (c) => {
  const clientId = c.env?.GITHUB_CLIENT_ID || "";
  const url = new URL(c.req.url);
  if (!isAllowedOrigin(url.origin, c.env)) {
    return c.text("Forbidden: Untrusted OAuth origin", 403);
  }
  const redirectUri = `${url.origin}/auth/callback/github`;
  if (!clientId) {
    const redirectParam2 = c.req.query("redirect");
    const desktopState2 = c.req.query("state") || c.req.query("desktop_state");
    if (redirectParam2 && isAllowedRedirect(redirectParam2, c.env)) {
      const errUrl = new URL(redirectParam2);
      errUrl.searchParams.set("error", "GitHub Sign-in is not configured yet (missing GITHUB_CLIENT_ID on server). Please use Google Sign-in.");
      if (desktopState2) errUrl.searchParams.set("state", desktopState2);
      return c.redirect(errUrl.toString());
    }
    return c.html(`
      <!DOCTYPE html>
      <html>
      <head><title>GitHub Sign-in Not Configured</title>
      <style>body{font-family:system-ui,-apple-system,sans-serif;background:#141311;color:#F5F1E8;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}
      .box{background:#1C1B19;border:1px solid rgba(245,241,232,0.15);padding:32px;border-radius:10px;max-width:480px;text-align:center;}
      h2{color:#D94B38;margin-top:0;}p{color:rgba(245,241,232,0.7);line-height:1.6;}code{background:#2A2926;padding:2px 6px;border-radius:4px;color:#4EBB7B;}
      </style></head>
      <body>
      <div class="box">
        <h2>GitHub Sign-in Not Configured</h2>
        <p>To enable GitHub sign-in, add <code>GITHUB_CLIENT_ID</code> and <code>GITHUB_CLIENT_SECRET</code> to your Cloudflare Worker.</p>
        <p>In the meantime, please use <strong>Sign in with Google</strong>.</p>
      </div>
      </body>
      </html>
    `, 503);
  }
  const csrf = generateOAuthState();
  const secret = c.env?.JWT_SECRET || (c.env?.ENVIRONMENT !== "production" ? DEFAULT_JWT_SECRET : "kiroku_auth_state_sec");
  const sig = await hmacSha256(csrf, secret);
  const redirectParam = c.req.query("redirect");
  const desktopState = c.req.query("state") || c.req.query("desktop_state");
  const meta = { sig };
  if (redirectParam && isAllowedRedirect(redirectParam, c.env)) {
    meta.redirect = redirectParam;
  }
  if (desktopState) {
    meta.desktopState = desktopState;
  }
  const state = packOAuthState(csrf, meta);
  const isHttps = url.protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  c.header("Set-Cookie", `oauth_state=${csrf}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=600`);
  const authUrl = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=read:user%20user:email&state=${encodeURIComponent(state)}`;
  return c.redirect(authUrl);
});
authApp.get("/auth/callback/google", async (c) => {
  const code = c.req.query("code");
  if (!code) return c.text("Missing authorization code", 400);
  const stateParam = c.req.query("state") || "";
  const { csrfToken, meta } = unpackOAuthState(stateParam);
  const cookieHeader = c.req.header("Cookie") || "";
  const cookies = parseCookies(cookieHeader);
  const cookieCsrf = cookies.oauth_state || "";
  const secret = c.env?.JWT_SECRET || (c.env?.ENVIRONMENT !== "production" ? DEFAULT_JWT_SECRET : null);
  if (!secret) {
    return c.text("Server authentication configuration error", 500);
  }
  let isCsrfValid = Boolean(csrfToken && cookieCsrf && (cookieCsrf === csrfToken || cookieCsrf === stateParam));
  if (!isCsrfValid && csrfToken && meta?.sig) {
    const expectedSig = await hmacSha256(csrfToken, secret);
    if (expectedSig && expectedSig === meta.sig) {
      isCsrfValid = true;
    }
  }
  if (!isCsrfValid) {
    return c.text("Invalid or expired OAuth state parameter (CSRF protection)", 400);
  }
  const clientId = c.env?.GOOGLE_CLIENT_ID || "";
  const clientSecret = c.env?.GOOGLE_CLIENT_SECRET || "";
  const url = new URL(c.req.url);
  if (!isAllowedOrigin(url.origin, c.env)) {
    return c.text("Forbidden: Untrusted OAuth origin", 403);
  }
  const redirectUri = `${url.origin}/auth/callback/google`;
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code"
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      return c.text("Failed to exchange Google OAuth code", 500);
    }
    const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await userRes.json();
    try {
      await initTursoSchema(c);
      await queryTurso(c, `
        INSERT INTO users (id, email, display_name, avatar_url, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          display_name = excluded.display_name,
          avatar_url = excluded.avatar_url;
      `, [
        String(profile.id),
        profile.email || "",
        profile.name || profile.login || "Kiroku Learner",
        profile.avatar_url || "",
        Math.floor(Date.now() / 1e3)
      ]);
    } catch (dbErr) {
      console.warn("[Auth] Turso user upsert warning:", dbErr.message);
    }
    const jwtToken = await signJwt({
      sub: profile.id,
      email: profile.email,
      name: profile.name,
      provider: "google",
      exp: Math.floor(Date.now() / 1e3) + 7 * 86400
    }, secret);
    const isHttps = url.protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
    const secureFlag = isHttps ? "; Secure" : "";
    c.header("Set-Cookie", `session=${jwtToken}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=604800`, { append: true });
    c.header("Set-Cookie", `oauth_state=; Path=/auth/callback; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=0`, { append: true });
    const redirectTarget = meta.redirect || null;
    const desktopState = meta.desktopState || null;
    if (redirectTarget && isAllowedRedirect(redirectTarget, c.env)) {
      const authCode = "krk_code_" + crypto.randomUUID().replace(/-/g, "");
      await storeAuthCode(authCode, {
        token: jwtToken,
        sub: String(profile.id),
        email: profile.email || "",
        name: profile.name || profile.login || "Learner",
        state: desktopState,
        expiresAt: Date.now() + 6e4
      }, c.env);
      const redirectUrl = new URL(redirectTarget);
      redirectUrl.searchParams.set("code", authCode);
      redirectUrl.searchParams.set("token", jwtToken);
      redirectUrl.searchParams.set("sub", String(profile.id));
      redirectUrl.searchParams.set("email", profile.email || "");
      redirectUrl.searchParams.set("name", profile.name || profile.login || "Learner");
      if (desktopState) {
        redirectUrl.searchParams.set("state", desktopState);
      }
      if (redirectUrl.protocol === "chrome-extension:") {
        return c.html(renderExtensionAuthLandingHtml({
          redirectUrl,
          jwtToken,
          authCode,
          desktopState,
          profile
        }));
      }
      return c.redirect(redirectUrl.toString());
    }
    const webRedirect = new URL("/", url.origin);
    webRedirect.searchParams.set("login", "success");
    webRedirect.searchParams.set("token", jwtToken);
    webRedirect.searchParams.set("sub", String(profile.id));
    webRedirect.searchParams.set("email", profile.email || "");
    webRedirect.searchParams.set("name", profile.name || profile.login || "Learner");
    return c.redirect(webRedirect.toString());
  } catch (err) {
    return c.text("Authentication error occurred", 500);
  }
});
authApp.get("/auth/callback/github", async (c) => {
  const code = c.req.query("code");
  if (!code) return c.text("Missing authorization code", 400);
  const stateParam = c.req.query("state") || "";
  const { csrfToken, meta } = unpackOAuthState(stateParam);
  const cookieHeader = c.req.header("Cookie") || "";
  const cookies = parseCookies(cookieHeader);
  const cookieCsrf = cookies.oauth_state || "";
  const secret = c.env?.JWT_SECRET || (c.env?.ENVIRONMENT !== "production" ? DEFAULT_JWT_SECRET : null);
  if (!secret) {
    return c.text("Server authentication configuration error", 500);
  }
  let isCsrfValid = Boolean(csrfToken && cookieCsrf && (cookieCsrf === csrfToken || cookieCsrf === stateParam));
  if (!isCsrfValid && csrfToken && meta?.sig) {
    const expectedSig = await hmacSha256(csrfToken, secret);
    if (expectedSig && expectedSig === meta.sig) {
      isCsrfValid = true;
    }
  }
  if (!isCsrfValid) {
    return c.text("Invalid or expired OAuth state parameter (CSRF protection)", 400);
  }
  const url = new URL(c.req.url);
  if (!isAllowedOrigin(url.origin, c.env)) {
    return c.text("Forbidden: Untrusted OAuth origin", 403);
  }
  const clientId = c.env?.GITHUB_CLIENT_ID || "";
  const clientSecret = c.env?.GITHUB_CLIENT_SECRET || "";
  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      return c.text("Failed to exchange GitHub OAuth code", 500);
    }
    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "User-Agent": "Kiroku-PWA"
      }
    });
    const profile = await userRes.json();
    let userEmail = profile.email || "";
    if (!userEmail) {
      try {
        const emailsRes = await fetch("https://api.github.com/user/emails", {
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`,
            "User-Agent": "Kiroku-PWA"
          }
        });
        if (emailsRes.ok) {
          const emails = await emailsRes.json();
          const primary = Array.isArray(emails) && (emails.find((e) => e.primary && e.verified) || emails[0]);
          if (primary && primary.email) userEmail = primary.email;
        }
      } catch (_) {
      }
    }
    try {
      await initTursoSchema(c);
      await queryTurso(c, `
        INSERT INTO users (id, email, display_name, avatar_url, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          display_name = excluded.display_name,
          avatar_url = excluded.avatar_url;
      `, [
        String(profile.id),
        userEmail,
        profile.name || profile.login || "Kiroku Learner",
        profile.avatar_url || "",
        Math.floor(Date.now() / 1e3)
      ]);
    } catch (dbErr) {
      console.warn("[Auth] Turso user upsert warning:", dbErr.message);
    }
    const jwtToken = await signJwt({
      sub: String(profile.id),
      name: profile.name || profile.login,
      provider: "github",
      exp: Math.floor(Date.now() / 1e3) + 7 * 86400
    }, secret);
    const isHttps = url.protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
    const secureFlag = isHttps ? "; Secure" : "";
    c.header("Set-Cookie", `session=${jwtToken}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=604800`, { append: true });
    c.header("Set-Cookie", `oauth_state=; Path=/auth/callback; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=0`, { append: true });
    const redirectTarget = meta.redirect || null;
    const desktopState = meta.desktopState || null;
    if (redirectTarget && isAllowedRedirect(redirectTarget, c.env)) {
      const authCode = "krk_code_" + crypto.randomUUID().replace(/-/g, "");
      await storeAuthCode(authCode, {
        token: jwtToken,
        sub: String(profile.id),
        email: userEmail,
        name: profile.name || profile.login || "Learner",
        state: desktopState,
        expiresAt: Date.now() + 6e4
      }, c.env);
      const redirectUrl = new URL(redirectTarget);
      redirectUrl.searchParams.set("code", authCode);
      redirectUrl.searchParams.set("token", jwtToken);
      redirectUrl.searchParams.set("sub", String(profile.id));
      redirectUrl.searchParams.set("email", userEmail);
      redirectUrl.searchParams.set("name", profile.name || profile.login || "Learner");
      if (desktopState) {
        redirectUrl.searchParams.set("state", desktopState);
      }
      if (redirectUrl.protocol === "chrome-extension:") {
        return c.html(renderExtensionAuthLandingHtml({
          redirectUrl,
          jwtToken,
          authCode,
          desktopState,
          profile: { ...profile, email: userEmail }
        }));
      }
      return c.redirect(redirectUrl.toString());
    }
    const webRedirect = new URL("/", url.origin);
    webRedirect.searchParams.set("login", "success");
    webRedirect.searchParams.set("token", jwtToken);
    webRedirect.searchParams.set("sub", String(profile.id));
    webRedirect.searchParams.set("email", userEmail);
    webRedirect.searchParams.set("name", profile.name || profile.login || "Learner");
    return c.redirect(webRedirect.toString());
  } catch (err) {
    return c.text("Authentication error occurred", 500);
  }
});
authApp.post("/auth/exchange", async (c) => {
  let body = {};
  try {
    body = await c.req.json();
  } catch (_) {
  }
  const code = body.code || c.req.query("code");
  if (!code || typeof code !== "string") {
    return c.json({ error: "Missing authorization code" }, 400);
  }
  const record = await consumeAuthCode(code, c.env);
  if (!record || Date.now() > record.expiresAt) {
    return c.json({ error: "Invalid or expired authorization code" }, 400);
  }
  if (record.state) {
    if (!body.state || body.state !== record.state) {
      return c.json({ error: "State mismatch" }, 400);
    }
  }
  return c.json({
    token: record.token,
    user: {
      id: record.sub,
      sub: record.sub,
      email: record.email,
      name: record.name,
      authenticated: true
    }
  });
});
authApp.get("/auth/me", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    return c.json({ authenticated: false, user: null }, 401);
  }
  const cookies = parseCookies(c.req.header("Cookie") || "");
  const token = auth.token || cookies.session || null;
  return c.json({ authenticated: true, user: auth.user, token, source: auth.source });
});
authApp.get("/api/user/token", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) {
    return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  }
  const user = auth.user;
  if (user.role === "guest" || user.provider === "guest") {
    return c.json({ error: "Forbidden", message: "Guest learners cannot generate persistent shortcut tokens" }, 403);
  }
  if (user.role === "service" || user.is_service) {
    return c.json({ error: "Forbidden", message: "Service credentials cannot generate user shortcut tokens" }, 403);
  }
  const token = await getUserToken(user.sub, c.env);
  return c.json({ token, user_id: user.sub, created_at: Date.now() });
});
authApp.post("/api/user/token/regenerate", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) {
    return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  }
  const user = auth.user;
  if (user.role === "guest" || user.provider === "guest") {
    return c.json({ error: "Forbidden", message: "Guest learners cannot generate persistent shortcut tokens" }, 403);
  }
  if (user.role === "service" || user.is_service) {
    return c.json({ error: "Forbidden", message: "Service credentials cannot generate user shortcut tokens" }, 403);
  }
  const token = await regenerateUserToken(user.sub, c.env);
  return c.json({ token, user_id: user.sub, regenerated: true, created_at: Date.now() });
});
authApp.post("/auth/logout", async (c) => {
  const cookieHeader = c.req.header("Cookie") || "";
  const cookies = parseCookies(cookieHeader);
  if (cookies.session) {
    await revokeToken(cookies.session, c.env);
  }
  const authHeader = c.req.header("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.startsWith("krk_live_")) {
      await revokeShortcutToken(token, c.env);
    } else {
      await revokeToken(token, c.env);
    }
  }
  c.header("Set-Cookie", "session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  return c.json({ status: "ok", logged_out: true });
});

// worker/index.js
var app = new Hono3();
app.onError((err, c) => {
  console.error("[Worker Error]", err);
  return c.json({
    error: "Internal Server Error",
    message: err?.message || "An unexpected error occurred"
  }, 500);
});
app.use("*", async (c, next) => {
  const origin = c.req.header("origin") || "";
  const allowed = isAllowedOrigin(origin, c.env);
  const corsHandler = cors({
    origin: /* @__PURE__ */ __name((orig) => allowed ? orig : null, "origin"),
    allowMethods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    exposeHeaders: ["Content-Length", "X-Kiroku-Version"],
    maxAge: 86400,
    credentials: allowed
  });
  return corsHandler(c, next);
});
app.options("*", (c) => c.text("", 204));
app.use("*", async (c, next) => {
  await next();
  c.res.headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' https://* http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; object-src 'none'; base-uri 'self';"
  );
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  c.res.headers.set("X-Frame-Options", "DENY");
});
var rateLimitMap = /* @__PURE__ */ new Map();
var RATE_LIMIT_CAPACITY = 30;
var RATE_LIMIT_WINDOW_MS = 60 * 1e3;
var REFILL_RATE = RATE_LIMIT_CAPACITY / RATE_LIMIT_WINDOW_MS;
function checkRateLimit(key, capacity = RATE_LIMIT_CAPACITY, windowMs = RATE_LIMIT_WINDOW_MS) {
  const now = Date.now();
  const refillRate = capacity / windowMs;
  let bucket = rateLimitMap.get(key);
  if (!bucket) {
    bucket = { tokens: capacity, lastRefill: now };
    rateLimitMap.set(key, bucket);
  } else {
    const elapsed = now - bucket.lastRefill;
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillRate);
    bucket.lastRefill = now;
  }
  if (rateLimitMap.size > 1e4) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (now - v.lastRefill > 5 * 60 * 1e3) rateLimitMap.delete(k);
    }
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true };
  }
  const waitSeconds = Math.ceil((1 - bucket.tokens) / (refillRate * 1e3)) || 1;
  return { allowed: false, retryAfter: Math.max(1, waitSeconds) };
}
__name(checkRateLimit, "checkRateLimit");
app.use("/auth/*", async (c, next) => {
  const ip = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for") || "127.0.0.1";
  const { allowed, retryAfter } = checkRateLimit(ip);
  if (!allowed) {
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "Rate limit exceeded", retry_after: retryAfter }, 429);
  }
  return await next();
});
app.route("/", authApp);
async function handleSyncPush(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== "production") {
      auth.user = { sub: "dev_user", role: "developer" };
    } else {
      return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: "Forbidden", message: "Service credentials cannot sync personal user cards" }, 403);
  }
  const userId = auth.user?.sub || "dev_user";
  const isProd = c.env?.ENVIRONMENT === "production";
  const hasTursoConfig = Boolean(c.env?.TURSO_DATABASE_URL && c.env?.TURSO_AUTH_TOKEN);
  if (isProd && !hasTursoConfig) {
    return c.json({ error: "Service Unavailable", message: "Turso database is not configured" }, 503);
  }
  const contentLength = parseInt(c.req.header("content-length") || "0", 10);
  if (contentLength > 512 * 1024) {
    return c.json({ error: "Payload Too Large", message: "Maximum sync payload size is 512KB" }, 413);
  }
  let body;
  try {
    const rawText = await c.req.text();
    if (rawText.length > 512 * 1024) {
      return c.json({ error: "Payload Too Large", message: "Maximum sync payload size is 512KB" }, 413);
    }
    body = JSON.parse(rawText);
  } catch {
    return c.json({ error: "Bad Request", message: "Invalid JSON body" }, 400);
  }
  const rawItems = Array.isArray(body) ? body : Array.isArray(body.ops) ? body.ops : Array.isArray(body.items) ? body.items : Array.isArray(body.cards) ? body.cards : [body];
  const items = rawItems.filter(Boolean);
  if (items.length > 100) {
    return c.json({ error: "Payload Too Large", message: "Maximum 100 items per sync push batch" }, 413);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const pushDeviceId = c.req.query("device_id") || c.req.header("x-device-id") || null;
  const createdIds = [];
  const failedIds = [];
  await initTursoSchema(c);
  const statements = [];
  for (const it of items) {
    const itemId = it.id || `sync_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const opType = it.op_type || it.op || "card_save";
    const itWithDevice = pushDeviceId && typeof it === "object" && !it.device_id ? { ...it, device_id: pushDeviceId } : it;
    const payloadStr = typeof itWithDevice === "string" ? itWithDevice : JSON.stringify(itWithDevice);
    statements.push({
      sql: `
        INSERT INTO user_op_log (id, user_id, op_type, payload, ack, attempts, created_at)
        VALUES (?, ?, ?, ?, 0, 0, ?)
        ON CONFLICT (user_id, id) DO UPDATE SET
          op_type = excluded.op_type,
          payload = excluded.payload,
          ack = 0,
          created_at = excluded.created_at
        WHERE json_extract(user_op_log.payload, '$.updated_at') IS NULL
           OR json_extract(excluded.payload, '$.updated_at') IS NULL
           OR json_extract(excluded.payload, '$.updated_at') >= json_extract(user_op_log.payload, '$.updated_at')
      `,
      args: [itemId, userId, opType, payloadStr, nowIso]
    });
    createdIds.push(itemId);
  }
  if (hasTursoConfig && statements.length > 0) {
    try {
      const txRes = await executeTursoTransaction(c, statements);
      if (txRes === null && (isProd || hasTursoConfig)) {
        return c.json({ error: "Database write failed", failed: createdIds }, 500);
      }
    } catch (err) {
      console.warn("[SyncPush] Batched transaction failed:", err.message);
      return c.json({ error: "Database write failed", failed: createdIds }, 500);
    }
  }
  if (items.length > 0 && createdIds.length === 0) {
    return c.json({ error: "Database write failed", failed: failedIds }, 500);
  }
  return c.json({
    status: failedIds.length === 0 ? "ok" : "partial",
    pushed: createdIds.length,
    ids: createdIds,
    failed: failedIds,
    cursor: nowIso
  });
}
__name(handleSyncPush, "handleSyncPush");
async function handleSyncPull(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== "production") {
      auth.user = { sub: "dev_user", role: "developer" };
    } else {
      return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: "Forbidden", message: "Service credentials cannot pull personal user cards" }, 403);
  }
  const userId = auth.user?.sub || "dev_user";
  const sinceCursor = c.req.query("since_cursor") || c.req.query("cursor") || null;
  const callerDeviceId = c.req.query("device_id") || c.req.header("x-device-id") || null;
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "50", 10)), 500);
  try {
    await initTursoSchema(c);
    let sql = `
      SELECT id, op_type, payload, ack, created_at
      FROM user_op_log
      WHERE user_id = ?
    `;
    const params = [userId];
    let effectiveCursor = sinceCursor;
    if (effectiveCursor) {
      if (effectiveCursor.includes("|")) {
        const [cursorTime, cursorId] = effectiveCursor.split("|");
        sql += ` AND (created_at > ? OR (created_at = ? AND id > ?))`;
        params.push(cursorTime, cursorTime, cursorId);
      } else {
        sql += ` AND created_at > ?`;
        params.push(effectiveCursor);
      }
    }
    params.push(limit);
    sql += ` ORDER BY created_at ASC, id ASC LIMIT ?`;
    const res = await queryTurso(c, sql, params);
    const rows = res?.rows || [];
    const items = rows.map((r) => {
      const id = r[0]?.value ?? r[0];
      const op_type = r[1]?.value ?? r[1];
      const payload_raw = r[2]?.value ?? r[2];
      const ack = r[3]?.value ?? r[3];
      const created_at = r[4]?.value ?? r[4];
      let payload = null;
      try {
        payload = typeof payload_raw === "string" ? JSON.parse(payload_raw) : payload_raw;
      } catch (_) {
      }
      return {
        id,
        op_type,
        status: "pending",
        expression: payload?.expression || payload?.term || "",
        reading: payload?.reading || "",
        meaning: payload?.meaning || "",
        sentence: payload?.sentence || "",
        sentence_meaning: payload?.sentence_meaning || "",
        deck_name: payload?.deck_name || "",
        created_at,
        payload
      };
    });
    const activeItems = callerDeviceId ? items.filter((it) => !it.payload?.device_id || it.payload.device_id !== callerDeviceId) : items;
    const newCursor = items.length > 0 ? `${items[items.length - 1].created_at}|${items[items.length - 1].id}` : sinceCursor;
    return c.json({
      items: activeItems,
      count: activeItems.length,
      cursor: newCursor,
      has_more: items.length >= limit
    });
  } catch (err) {
    console.warn("[SyncPull] Error querying user_op_log:", err.message);
    return c.json({ items: [], count: 0, cursor: sinceCursor, has_more: false, error: err.message }, 500);
  }
}
__name(handleSyncPull, "handleSyncPull");
async function handleSyncAck(c) {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated) {
    if (c.env?.ENVIRONMENT !== "production") {
      auth.user = { sub: "dev_user", role: "developer" };
    } else {
      return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
    }
  }
  if (auth.user?.is_service) {
    return c.json({ error: "Forbidden", message: "Service credentials cannot acknowledge personal user sync items" }, 403);
  }
  const userId = auth.user?.sub || "dev_user";
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Bad Request", message: "Invalid JSON body" }, 400);
  }
  const ids = Array.isArray(body) ? body : Array.isArray(body.ids) ? body.ids : [body.id];
  const validIds = ids.filter(Boolean);
  if (validIds.length > 100) {
    return c.json({ error: "Payload Too Large", message: "Maximum 100 ids per ack request" }, 413);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  let actuallyAcked = 0;
  if (validIds.length > 0) {
    const isProd = c.env?.ENVIRONMENT === "production";
    const hasTurso = Boolean(c.env?.TURSO_DATABASE_URL && c.env?.TURSO_AUTH_TOKEN);
    if (isProd && !hasTurso) {
      return c.json({ error: "Service Unavailable", message: "Turso database is not configured" }, 503);
    }
    await initTursoSchema(c);
    if (hasTurso) {
      const statements = validIds.map((id) => ({
        sql: `UPDATE user_op_log SET ack = 1, acked_at = ? WHERE user_id = ? AND id = ?`,
        args: [nowIso, userId, id]
      }));
      const txRes = await executeTursoTransaction(c, statements);
      if (Array.isArray(txRes)) {
        for (const r of txRes) {
          const resObj = r?.response?.result || r;
          const count = resObj?.affected_row_count ?? resObj?.rows_affected;
          if (typeof count === "number") {
            actuallyAcked += count;
          }
        }
      }
    } else {
      actuallyAcked = validIds.length;
    }
  }
  return c.json({ status: "ok", acked: actuallyAcked });
}
__name(handleSyncAck, "handleSyncAck");
app.post("/api/sync/push", handleSyncPush);
app.post("/sync/push", handleSyncPush);
app.get("/api/sync/pull", handleSyncPull);
app.get("/sync/pull", handleSyncPull);
app.post("/api/sync/ack", handleSyncAck);
app.post("/sync/ack", handleSyncAck);
app.post("/api/oplog/lease", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const requeueId = c.req.query("requeue");
  if (requeueId) {
    await initTursoSchema(c);
    await queryTurso(
      c,
      `UPDATE user_op_log SET ack = 0, attempts = 0 WHERE user_id = ? AND id = ?`,
      [auth.user.sub, requeueId]
    );
  }
  return c.json({ status: "ok", requeued: requeueId || null });
});
app.get("/api/user/manga/list", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT b.book_id, b.title, b.filename, b.file_type, b.size, b.total_pages, b.uploaded_at, b.cover_url,
      CASE WHEN (b.file_data IS NOT NULL AND b.file_data != '') OR EXISTS (SELECT 1 FROM user_manga_chunks c WHERE c.user_id = b.user_id AND c.book_id = b.book_id) THEN 1 ELSE 0 END AS has_file,
      COALESCE(p.page_number, 1) AS current_page,
      COALESCE(p.completed, 0) AS completed,
      p.last_read_at,
      (SELECT COUNT(*) FROM user_manga_ocr_pages o WHERE o.user_id = b.user_id AND o.book_id = b.book_id) AS ocr_page_count,
      COALESCE(p.bubble_display, 'show') AS bubble_display
    FROM user_manga_books b
    LEFT JOIN user_manga_progress p ON b.user_id = p.user_id AND b.book_id = p.manga_id AND (p.chapter_number = 1 OR p.chapter_number IS NULL)
    WHERE b.user_id = ?
    ORDER BY b.uploaded_at DESC
  `, [userId]);
  const rows = res?.rows || [];
  const books = rows.map((r) => {
    const bookId = String(r[0]?.value ?? r[0]);
    const title = String((r[1]?.value ?? r[1]) || "Untitled Manga");
    const filename = String((r[2]?.value ?? r[2]) || "");
    const fileType = String((r[3]?.value ?? r[3]) || "pdf");
    const size = Number((r[4]?.value ?? r[4]) || 0);
    const totalPages = Number((r[5]?.value ?? r[5]) || 1);
    const uploadedAt = Number((r[6]?.value ?? r[6]) || 0);
    const coverUrl = String((r[7]?.value ?? r[7]) || "");
    const hasFile = Boolean(Number((r[8]?.value ?? r[8]) || 0));
    const currentPage = Number((r[9]?.value ?? r[9]) || 1);
    const completed = Boolean(Number((r[10]?.value ?? r[10]) || 0));
    const lastReadAt = Number((r[11]?.value ?? r[11]) || uploadedAt);
    const ocrPageCount = Number((r[12]?.value ?? r[12]) || 0);
    const bubbleDisplay = String((r[13]?.value ?? r[13]) || "show");
    return {
      id: bookId,
      book_id: bookId,
      title,
      filename,
      file_name: filename,
      file_type: fileType,
      type: fileType,
      size,
      file_size: size,
      page_count: totalPages,
      total_pages: totalPages,
      uploaded_at: uploadedAt,
      cover_url: coverUrl,
      has_file: hasFile,
      current_page: currentPage,
      completed,
      last_read_at: lastReadAt,
      ocr_page_count: ocrPageCount,
      ocr_cached: ocrPageCount > 0,
      bubble_display: bubbleDisplay,
      cloud: true
    };
  });
  return c.json({ books });
});
app.get("/api/user/manga/:book_id/chunks", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  const manifestRes = await queryTurso(c, `
    SELECT generation_id, total_bytes, chunk_size, total_chunks, file_hash, chunk_hashes, status
    FROM user_manga_upload_manifests
    WHERE user_id = ? AND book_id = ?
    ORDER BY created_at DESC LIMIT 1
  `, [userId, bookId]);
  const manifestRow = manifestRes?.rows?.[0];
  const manifest = manifestRow ? {
    generation_id: String(manifestRow[0]?.value ?? manifestRow[0]),
    total_bytes: Number(manifestRow[1]?.value ?? manifestRow[1]),
    chunk_size: Number(manifestRow[2]?.value ?? manifestRow[2]),
    total_chunks: Number(manifestRow[3]?.value ?? manifestRow[3]),
    file_hash: String(manifestRow[4]?.value ?? manifestRow[4]),
    chunk_hashes: JSON.parse(String((manifestRow[5]?.value ?? manifestRow[5]) || "[]")),
    status: String(manifestRow[6]?.value ?? manifestRow[6])
  } : null;
  let querySql = `
    SELECT chunk_index, total_chunks, generation_id, chunk_hash FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ?
  `;
  const queryArgs = [userId, bookId];
  if (manifest?.generation_id) {
    querySql += ` AND (generation_id = ? OR generation_id = '' OR generation_id IS NULL)`;
    queryArgs.push(manifest.generation_id);
  }
  querySql += ` ORDER BY chunk_index ASC`;
  const res = await queryTurso(c, querySql, queryArgs);
  const rows = res?.rows || [];
  if (rows.length === 0) {
    const legacy = await queryTurso(c, `SELECT (file_data IS NOT NULL AND file_data != '') AS has_legacy FROM user_manga_books WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
    const hasLegacy = Boolean(Number(legacy?.rows?.[0]?.[0]?.value ?? legacy?.rows?.[0]?.[0]));
    if (hasLegacy) {
      return c.json({ ok: true, book_id: bookId, total_chunks: 1, uploaded_chunks: 1, complete: true, chunk_indices: [0], is_legacy: true });
    }
    return c.json({
      ok: true,
      book_id: bookId,
      total_chunks: manifest?.total_chunks || 0,
      uploaded_chunks: 0,
      complete: false,
      chunk_indices: [],
      generation_id: manifest?.generation_id || null,
      file_hash: manifest?.file_hash || null,
      is_verified: false
    });
  }
  const totalChunks = manifest?.total_chunks || Number(rows[0][1]?.value ?? rows[0][1]);
  const chunkIndices = rows.map((r) => Number(r[0]?.value ?? r[0]));
  const isContiguous = chunkIndices.length === totalChunks && totalChunks > 0 && chunkIndices.every((idx, i) => idx === i);
  const isVerified = Boolean(manifest ? manifest.status === "verified" && isContiguous : isContiguous);
  return c.json({
    ok: true,
    book_id: bookId,
    total_chunks: totalChunks,
    uploaded_chunks: chunkIndices.length,
    uploaded_count: chunkIndices.length,
    complete: isVerified,
    is_contiguous: isContiguous,
    is_verified: isVerified,
    generation_id: manifest?.generation_id || null,
    file_hash: manifest?.file_hash || null,
    chunk_hashes: manifest?.chunk_hashes || [],
    chunk_indices: chunkIndices,
    chunks: chunkIndices
  });
});
app.post("/api/user/manga/:book_id/upload/init", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const body = await c.req.json();
  const generationId = String(body.generation_id || body.generationId || `gen_${Date.now()}`);
  const totalBytes = Number(body.total_bytes || body.totalBytes || 0);
  const chunkSize = Number(body.chunk_size || body.chunkSize || 2 * 1024 * 1024);
  const totalChunks = Number(body.total_chunks || body.totalChunks || 0);
  const fileHash = String(body.file_hash || body.hash || "");
  const rawChunkHashes = body.chunk_hashes || body.chunkHashes || [];
  const chunkHashes = Array.isArray(rawChunkHashes) ? JSON.stringify(rawChunkHashes) : "[]";
  if (!totalChunks || totalChunks <= 0 || !fileHash) {
    return c.json({ error: "Invalid manifest: missing total_chunks or file_hash" }, 400);
  }
  await initTursoSchema(c);
  try {
    const prevGenRes = await queryTurso(c, `
      SELECT generation_id FROM user_manga_upload_manifests
      WHERE user_id = ? AND book_id = ? AND status = 'uploading' AND generation_id != ?
    `, [userId, bookId, generationId]);
    for (const r of prevGenRes?.rows || []) {
      const oldGen = String(r[0]?.value ?? r[0]);
      if (oldGen) {
        await queryTurso(c, `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ? AND generation_id = ?`, [userId, bookId, oldGen]);
      }
    }
  } catch (_) {
  }
  await queryTurso(c, `
    INSERT INTO user_manga_upload_manifests (user_id, book_id, generation_id, total_bytes, chunk_size, total_chunks, file_hash, chunk_hashes, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?)
    ON CONFLICT (user_id, book_id, generation_id) DO UPDATE SET
      total_bytes = excluded.total_bytes,
      chunk_size = excluded.chunk_size,
      total_chunks = excluded.total_chunks,
      file_hash = excluded.file_hash,
      chunk_hashes = excluded.chunk_hashes,
      status = 'uploading',
      created_at = excluded.created_at
  `, [userId, bookId, generationId, totalBytes, chunkSize, totalChunks, fileHash, chunkHashes, Math.floor(Date.now() / 1e3)]);
  return c.json({
    ok: true,
    book_id: bookId,
    generation_id: generationId,
    total_chunks: totalChunks,
    file_hash: fileHash
  });
});
app.post("/api/user/manga/:book_id/upload/verify", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const body = await c.req.json();
  const generationId = String(body.generation_id || body.generationId || "");
  const fileHash = String(body.file_hash || body.hash || "");
  await initTursoSchema(c);
  const manifestRes = await queryTurso(c, `
    SELECT total_chunks, file_hash, total_bytes, status, chunk_hashes, chunk_size FROM user_manga_upload_manifests
    WHERE user_id = ? AND book_id = ? AND generation_id = ?
  `, [userId, bookId, generationId]);
  const manifestRow = manifestRes?.rows?.[0];
  if (!manifestRow) {
    return c.json({ error: "Upload manifest not found for generation", generation_id: generationId }, 404);
  }
  const totalChunks = Number(manifestRow[0]?.value ?? manifestRow[0]);
  const expectedHash = String(manifestRow[1]?.value ?? manifestRow[1]);
  const expectedTotalBytes = Number(manifestRow[2]?.value ?? manifestRow[2] ?? 0);
  let expectedChunkHashes = [];
  try {
    const rawChunkHashes = manifestRow[4]?.value ?? manifestRow[4];
    if (rawChunkHashes) {
      expectedChunkHashes = typeof rawChunkHashes === "string" ? JSON.parse(rawChunkHashes) : rawChunkHashes;
    }
  } catch (_) {
  }
  if (fileHash && expectedHash && fileHash !== expectedHash) {
    return c.json({ error: "Final file checksum mismatch", expected: expectedHash, provided: fileHash }, 400);
  }
  const chunksRes = await queryTurso(c, `
    SELECT chunk_index, generation_id, chunk_hash, chunk_data FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ?
    ORDER BY chunk_index ASC
  `, [userId, bookId]);
  const rows = chunksRes?.rows || [];
  const matchingChunks = rows.filter((r) => {
    const gen = String(r[1]?.value ?? r[1] ?? "");
    return !gen || gen === generationId;
  });
  const indices = matchingChunks.map((r) => Number(r[0]?.value ?? r[0]));
  const isContiguous = indices.length === totalChunks && indices.every((idx, i) => idx === i);
  if (!isContiguous) {
    return c.json({
      error: "Upload verification failed: missing or non-contiguous chunks",
      total_chunks: totalChunks,
      uploaded_chunks: indices.length,
      indices
    }, 400);
  }
  let totalReconstructedBytes = 0;
  for (let i = 0; i < matchingChunks.length; i++) {
    const r = matchingChunks[i];
    const chunkIdx = Number(r[0]?.value ?? r[0]);
    const storedChunkHash = String(r[2]?.value ?? r[2] ?? "");
    const chunkData = String(r[3]?.value ?? r[3] ?? "");
    if (chunkData) {
      const padding = chunkData.endsWith("==") ? 2 : chunkData.endsWith("=") ? 1 : 0;
      const byteLen = Math.floor(chunkData.length * 3 / 4) - padding;
      totalReconstructedBytes += Math.max(0, byteLen);
    }
    if (Array.isArray(expectedChunkHashes) && expectedChunkHashes.length === totalChunks) {
      const expectedChunkHash = expectedChunkHashes[chunkIdx];
      if (expectedChunkHash) {
        if (!storedChunkHash || storedChunkHash !== expectedChunkHash) {
          return c.json({
            error: `Chunk cryptographic hash mismatch at index ${chunkIdx}`,
            chunk_index: chunkIdx,
            expected_hash: expectedChunkHash,
            stored_hash: storedChunkHash
          }, 400);
        }
      }
    }
  }
  if (expectedTotalBytes > 0 && totalReconstructedBytes > 0 && expectedTotalBytes !== totalReconstructedBytes) {
    return c.json({
      error: "Total uploaded byte length mismatch",
      expected_bytes: expectedTotalBytes,
      actual_bytes: totalReconstructedBytes
    }, 400);
  }
  await queryTurso(c, `
    UPDATE user_manga_upload_manifests
    SET status = 'verified', verified_at = ?
    WHERE user_id = ? AND book_id = ? AND generation_id = ?
  `, [Math.floor(Date.now() / 1e3), userId, bookId, generationId]);
  return c.json({
    ok: true,
    verified: true,
    book_id: bookId,
    generation_id: generationId,
    file_hash: expectedHash,
    total_chunks: totalChunks
  });
});
app.get("/api/user/manga/:book_id/chunk/:chunk_index", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const chunkIndex = parseInt(c.req.param("chunk_index"), 10);
  const generationId = c.req.query("generation_id") || c.req.query("generationId") || null;
  await initTursoSchema(c);
  let sql = `
    SELECT chunk_data, total_chunks, generation_id, chunk_hash FROM user_manga_chunks
    WHERE user_id = ? AND book_id = ? AND chunk_index = ?
  `;
  const args = [userId, bookId, chunkIndex];
  if (generationId) {
    sql += ` AND (generation_id = ? OR generation_id = '' OR generation_id IS NULL)`;
    args.push(generationId);
  }
  const res = await queryTurso(c, sql, args);
  const row = res?.rows?.[0];
  if (!row) {
    return c.json({ error: "Chunk not found" }, 404);
  }
  return c.json({
    ok: true,
    book_id: bookId,
    chunk_index: chunkIndex,
    total_chunks: Number(row[1]?.value ?? row[1]),
    chunk_data: row[0]?.value ?? row[0],
    generation_id: row[2]?.value ?? row[2] ?? null,
    chunk_hash: row[3]?.value ?? row[3] ?? null
  });
});
app.post("/api/user/manga/:book_id/chunk", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const body = await c.req.json();
  const chunkIndex = parseInt(body.chunk_index, 10);
  const totalChunks = parseInt(body.total_chunks, 10);
  const chunkData = body.chunk_data || "";
  const generationId = String(body.generation_id || body.generationId || "");
  const expectedChunkHash = String(body.chunk_hash || body.chunkHash || "");
  if (isNaN(chunkIndex) || isNaN(totalChunks) || !chunkData || totalChunks <= 0 || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return c.json({ error: "Invalid chunk payload: out of bounds or empty" }, 400);
  }
  await initTursoSchema(c);
  if (generationId) {
    const manifestRes = await queryTurso(c, `
      SELECT generation_id, total_chunks, chunk_hashes FROM user_manga_upload_manifests
      WHERE user_id = ? AND book_id = ?
      ORDER BY created_at DESC LIMIT 1
    `, [userId, bookId]);
    const manifestRow = manifestRes?.rows?.[0];
    if (manifestRow) {
      const activeGen = String(manifestRow[0]?.value ?? manifestRow[0]);
      if (activeGen && activeGen !== generationId) {
        return c.json({ error: "Upload generation mismatch: chunk belongs to outdated generation", active_generation: activeGen, received_generation: generationId }, 409);
      }
    }
  }
  let computedChunkHash = "";
  try {
    const binaryStr = atob(chunkData);
    const buf = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) buf[i] = binaryStr.charCodeAt(i);
    const digest = await crypto.subtle.digest("SHA-256", buf);
    computedChunkHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch (_) {
    return c.json({ error: "Failed to decode base64 chunk data" }, 400);
  }
  if (expectedChunkHash && expectedChunkHash !== computedChunkHash) {
    return c.json({ error: "Chunk cryptographic checksum mismatch", expected: expectedChunkHash, actual: computedChunkHash }, 400);
  }
  await queryTurso(c, `
    INSERT INTO user_manga_chunks (user_id, book_id, chunk_index, total_chunks, chunk_data, created_at, generation_id, chunk_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id, chunk_index) DO UPDATE SET
      total_chunks = excluded.total_chunks,
      chunk_data = excluded.chunk_data,
      created_at = excluded.created_at,
      generation_id = excluded.generation_id,
      chunk_hash = excluded.chunk_hash
  `, [userId, bookId, chunkIndex, totalChunks, chunkData, Math.floor(Date.now() / 1e3), generationId, computedChunkHash]);
  return c.json({
    ok: true,
    book_id: bookId,
    chunk_index: chunkIndex,
    total_chunks: totalChunks,
    generation_id: generationId,
    chunk_hash: computedChunkHash
  });
});
app.post("/api/user/manga/:book_id/progress", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const body = await c.req.json();
  const pageNumber = Number(body.page || body.page_number || body.currentPage || 1);
  const chapterNumber = Number(body.chapter || body.chapter_number || 1);
  const completed = body.completed ? 1 : 0;
  const lastReadAt = Number(body.last_read_at || body.lastReadAt || Math.floor(Date.now() / 1e3));
  const bubbleDisplay = body.bubble_display || body.bubbleDisplay || null;
  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_manga_progress (user_id, manga_id, chapter_number, page_number, completed, last_read_at, bubble_display)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 'show'))
    ON CONFLICT (user_id, manga_id, chapter_number) DO UPDATE SET
      page_number = excluded.page_number,
      completed = excluded.completed,
      last_read_at = excluded.last_read_at,
      bubble_display = COALESCE(excluded.bubble_display, user_manga_progress.bubble_display, 'show')
    WHERE excluded.last_read_at >= user_manga_progress.last_read_at OR user_manga_progress.last_read_at IS NULL
  `, [userId, bookId, chapterNumber, pageNumber, completed, lastReadAt, bubbleDisplay]);
  return c.json({ ok: true, book_id: bookId, page_number: pageNumber, completed, last_read_at: lastReadAt, bubble_display: bubbleDisplay || "show" });
});
app.post("/api/user/manga/:book_id/annotations", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const body = await c.req.json();
  const pageNumber = Number(body.page_number || body.pageNum || 1);
  const dataJson = typeof body.strokes === "object" ? JSON.stringify(body.strokes) : String(body.data_json || body.strokes || "[]");
  const updatedAt = Number(body.updated_at || body.updatedAt || Math.floor(Date.now() / 1e3));
  await initTursoSchema(c);
  await queryTurso(c, `
    INSERT INTO user_manga_annotations (user_id, book_id, page_number, data_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id, page_number) DO UPDATE SET
      data_json = excluded.data_json,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= user_manga_annotations.updated_at OR user_manga_annotations.updated_at IS NULL
  `, [userId, bookId, pageNumber, dataJson, updatedAt]);
  return c.json({ ok: true, book_id: bookId, page_number: pageNumber, updated_at: updatedAt });
});
app.get("/api/user/manga/:book_id/annotations", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT page_number, data_json, updated_at FROM user_manga_annotations
    WHERE user_id = ? AND book_id = ?
    ORDER BY page_number ASC
  `, [userId, bookId]);
  const rows = res?.rows || [];
  const annotations = rows.map((r) => ({
    page_number: Number(r[0]?.value ?? r[0]),
    strokes: JSON.parse(String((r[1]?.value ?? r[1]) || "[]")),
    updated_at: Number((r[2]?.value ?? r[2]) || 0)
  }));
  return c.json({ ok: true, book_id: bookId, annotations });
});
app.delete("/api/user/manga/:book_id/annotations/:page_number", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  const pageNumber = Number(c.req.param("page_number"));
  await initTursoSchema(c);
  await queryTurso(c, `
    DELETE FROM user_manga_annotations
    WHERE user_id = ? AND book_id = ? AND page_number = ?
  `, [userId, bookId, pageNumber]);
  return c.json({ ok: true, book_id: bookId, page_number: pageNumber });
});
app.delete("/api/user/manga/:book_id/chunks", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  await queryTurso(c, `DELETE FROM user_manga_upload_manifests WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  return c.json({ ok: true, book_id: bookId });
});
app.post("/api/user/manga/upload", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const bookId = String(body?.book_id || "").trim();
  if (!bookId) return c.json({ error: "book_id required" }, 400);
  await initTursoSchema(c);
  const nowSec = Math.floor(Date.now() / 1e3);
  await queryTurso(c, `
    INSERT INTO user_manga_books (
      user_id, book_id, title, filename, file_type, size, total_pages, uploaded_at, cover_url, file_data
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, book_id) DO UPDATE SET
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_manga_books.title END,
      filename = CASE WHEN excluded.filename != '' THEN excluded.filename ELSE user_manga_books.filename END,
      file_type = CASE WHEN excluded.file_type != '' THEN excluded.file_type ELSE user_manga_books.file_type END,
      size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE user_manga_books.size END,
      total_pages = CASE WHEN excluded.total_pages > 0 THEN excluded.total_pages ELSE user_manga_books.total_pages END,
      uploaded_at = excluded.uploaded_at,
      cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE user_manga_books.cover_url END,
      file_data = CASE WHEN excluded.file_data != '' THEN excluded.file_data ELSE user_manga_books.file_data END
  `, [
    userId,
    bookId,
    String(body?.title || "Untitled Manga"),
    String(body?.filename || ""),
    String(body?.file_type || "cbz"),
    Number(body?.size || 0) || 0,
    Number(body?.total_pages || 1) || 1,
    nowSec,
    String(body?.cover_url || ""),
    String(body?.file_data || "")
  ]);
  return c.json({ ok: true, book_id: bookId });
});
app.get("/api/user/manga/:book_id/file", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  const res = await queryTurso(
    c,
    `SELECT file_data, filename, file_type FROM user_manga_books WHERE user_id = ? AND book_id = ? LIMIT 1`,
    [userId, bookId]
  );
  const row = res.rows?.[0];
  const rawData = row ? String(_cellVal(row[0], "") || "") : "";
  if (!rawData) return c.json({ error: "Manga file not found" }, 404);
  const b64 = rawData.includes(",") ? rawData.split(",", 2)[1] : rawData;
  const binStr = atob(b64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  const fType = String(_cellVal(row[2], "cbz") || "cbz").toLowerCase();
  const contentType = fType === "pdf" ? "application/pdf" : "application/octet-stream";
  return new Response(bytes, { status: 200, headers: { "Content-Type": contentType } });
});
app.get("/api/user/manga/library-state", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_manga_library_state (user_id TEXT PRIMARY KEY, folders_json TEXT, bookmarks_json TEXT, updated_at INTEGER)`);
  const res = await queryTurso(c, `SELECT folders_json, bookmarks_json, updated_at FROM user_manga_library_state WHERE user_id = ?`, [userId]);
  const r = res?.rows?.[0];
  if (!r) return c.json({ ok: true, folders: [], bookmarks: {}, updated_at: 0 });
  return c.json({
    ok: true,
    folders: JSON.parse(String((r[0]?.value ?? r[0]) || "[]")),
    bookmarks: JSON.parse(String((r[1]?.value ?? r[1]) || "{}")),
    updated_at: Number((r[2]?.value ?? r[2]) || 0)
  });
});
app.post("/api/user/manga/library-state", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const foldersJson = JSON.stringify(Array.isArray(body?.folders) ? body.folders : []);
  const bookmarksJson = JSON.stringify(body?.bookmarks && typeof body.bookmarks === "object" ? body.bookmarks : {});
  const updatedAt = Math.floor(Date.now() / 1e3);
  await initTursoSchema(c);
  await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_manga_library_state (user_id TEXT PRIMARY KEY, folders_json TEXT, bookmarks_json TEXT, updated_at INTEGER)`);
  await queryTurso(c, `
    INSERT INTO user_manga_library_state (user_id, folders_json, bookmarks_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      folders_json = excluded.folders_json,
      bookmarks_json = excluded.bookmarks_json,
      updated_at = excluded.updated_at
  `, [userId, foldersJson, bookmarksJson, updatedAt]);
  return c.json({ ok: true, updated_at: updatedAt });
});
app.delete("/api/user/manga/:book_id", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  await executeTursoTransaction(c, [
    { sql: `DELETE FROM user_manga_books WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_progress WHERE user_id = ? AND manga_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_annotations WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_ocr_pages WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_chunks WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] },
    { sql: `DELETE FROM user_manga_upload_manifests WHERE user_id = ? AND book_id = ?`, args: [userId, bookId] }
  ]);
  return c.json({ ok: true, deleted: true, book_id: bookId });
});
app.post("/api/user/manga/ocr/batch", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json();
  const bookId = body.book_id || body.bookId;
  const pages = body.pages;
  if (!bookId || !Array.isArray(pages)) {
    return c.json({ error: "Invalid payload: book_id and pages array required" }, 400);
  }
  await initTursoSchema(c);
  const now = Math.floor(Date.now() / 1e3);
  for (const p of pages) {
    const pageNum = Number(p.page_number ?? p.page ?? 1);
    const bubblesJson = typeof p.bubbles === "object" ? JSON.stringify(p.bubbles) : typeof p === "object" ? JSON.stringify(p) : "[]";
    await queryTurso(c, `
      INSERT INTO user_manga_ocr_pages (user_id, book_id, page_number, bubbles_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, book_id, page_number) DO UPDATE SET
        bubbles_json = excluded.bubbles_json,
        updated_at = excluded.updated_at
    `, [userId, bookId, pageNum, bubblesJson, now]);
  }
  return c.json({ ok: true, book_id: bookId, count: pages.length });
});
app.get("/api/user/manga/ocr/:book_id", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT page_number, bubbles_json, updated_at FROM user_manga_ocr_pages
    WHERE user_id = ? AND book_id = ?
    ORDER BY page_number ASC
  `, [userId, bookId]);
  const rows = res?.rows || [];
  const pages = rows.map((r) => {
    let bubbles = [];
    try {
      const raw2 = String((r[1]?.value ?? r[1]) || "[]");
      const parsed = JSON.parse(raw2);
      bubbles = Array.isArray(parsed) ? parsed : parsed?.bubbles || [];
    } catch (_) {
    }
    return {
      page_number: Number(r[0]?.value ?? r[0]),
      bubbles,
      updated_at: Number((r[2]?.value ?? r[2]) || 0)
    };
  });
  return c.json({ ok: true, book_id: bookId, pages });
});
app.delete("/api/user/manga/ocr/:book_id", async (c) => {
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized" }, 401);
  const userId = auth.user.sub;
  const bookId = c.req.param("book_id");
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_manga_ocr_pages WHERE user_id = ? AND book_id = ?`, [userId, bookId]);
  return c.json({ ok: true, book_id: bookId });
});
function _isTestFixtureSeries(name) {
  const s = String(name || "").trim().toLowerCase();
  return !s || s === "test-series" || s === "test-anime" || s.startsWith("test_") || s.startsWith("test-") || s.startsWith("mock-");
}
__name(_isTestFixtureSeries, "_isTestFixtureSeries");
function _cellVal(cell, fallback = null) {
  if (cell === null || cell === void 0) return fallback;
  if (typeof cell === "object" && "value" in cell) return cell.value ?? fallback;
  return cell;
}
__name(_cellVal, "_cellVal");
app.get("/api/link/series", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const mediaFilter = (c.req.query("media_type") || "").trim().toLowerCase();
  const includeUnmined = c.req.query("include_unmined") === "true";
  await initTursoSchema(c);
  const progRes = await queryTurso(c, `
    SELECT
      p.series_id, p.episode_number, p.last_position_ms, p.duration_ms,
      p.completed, p.mined_card_count, p.last_watched_at, p.poster_url,
      p.series_title, p.title_native, p.title_english, p.synopsis, p.media_type,
      COALESCE(NULLIF(p.cue_hash, ''), c.cue_hash, '') AS cue_hash,
      CASE WHEN c.cue_hash IS NOT NULL THEN 1 ELSE 0 END AS has_cues,
      COALESCE(c.known_pct, 0.0) AS known_pct,
      COALESCE(c.title, '') AS cue_title,
      COALESCE(p.source_url, '') AS source_url
    FROM user_anime_progress p
    LEFT JOIN user_episode_cues c
      ON c.user_id = p.user_id
      AND (
        (p.cue_hash != '' AND c.cue_hash = p.cue_hash)
        OR (c.series = p.series_id AND c.episode_number = p.episode_number)
      )
    WHERE p.user_id = ?
    ORDER BY p.last_watched_at DESC
  `, [userId]);
  const seriesMap = /* @__PURE__ */ new Map();
  const seenCues = /* @__PURE__ */ new Set();
  for (const r of progRes?.rows || []) {
    const seriesId = String(_cellVal(r[0], ""));
    const epNum = Number(_cellVal(r[1], 1)) || 1;
    const lastPos = Number(_cellVal(r[2], 0)) || 0;
    const durMs = Number(_cellVal(r[3], 0)) || 0;
    const completed = Boolean(Number(_cellVal(r[4], 0)));
    const minedCount = Number(_cellVal(r[5], 0)) || 0;
    const lastWatched = Number(_cellVal(r[6], 0)) || 0;
    const posterUrl = String(_cellVal(r[7], "") || "");
    const seriesTitle = String(_cellVal(r[8], "") || "");
    const titleNative = String(_cellVal(r[9], "") || "");
    const titleEnglish = String(_cellVal(r[10], "") || "");
    const synopsis = String(_cellVal(r[11], "") || "");
    const mediaType = String(_cellVal(r[12], "anime") || "anime");
    const cueHash = String(_cellVal(r[13], "") || "");
    const hasCues = Boolean(Number(_cellVal(r[14], 0)));
    const knownPct = Number(_cellVal(r[15], 0)) || 0;
    const cueTitle = String(_cellVal(r[16], "") || "");
    const sourceUrl = String(_cellVal(r[17], "") || "");
    if (_isTestFixtureSeries(seriesId) && _isTestFixtureSeries(seriesTitle)) continue;
    const rawName = seriesTitle || seriesId || "Anime";
    let targetGroup = null;
    if (posterUrl) {
      for (const g of seriesMap.values()) {
        if (g.poster_url && g.poster_url === posterUrl) {
          targetGroup = g;
          break;
        }
      }
    }
    if (!targetGroup) {
      const candidateSlugs = [rawName, seriesId, titleEnglish, titleNative].map(_normSeriesSlug).filter(Boolean);
      for (const g of seriesMap.values()) {
        const gSlugs = [g.series, g.title_english, g.title_native].map(_normSeriesSlug).filter(Boolean);
        if (candidateSlugs.some((cs) => gSlugs.includes(cs))) {
          targetGroup = g;
          break;
        }
      }
    }
    if (!targetGroup) {
      const isJpOnly = /[\u3040-\u30ff\u4e00-\u9fff]/.test(rawName) && !/[a-zA-Z]/.test(rawName);
      targetGroup = {
        series: rawName,
        title_english: titleEnglish || (!isJpOnly ? rawName : ""),
        title_native: titleNative || (isJpOnly ? rawName : ""),
        media_type: mediaType,
        poster_url: posterUrl,
        synopsis,
        episodes: []
      };
      seriesMap.set(rawName, targetGroup);
    } else {
      const isJpOnly = /[\u3040-\u30ff\u4e00-\u9fff]/.test(rawName) && !/[a-zA-Z]/.test(rawName);
      if (!targetGroup.poster_url && posterUrl) targetGroup.poster_url = posterUrl;
      if (!targetGroup.synopsis && synopsis) targetGroup.synopsis = synopsis;
      if (isJpOnly && !targetGroup.title_native) targetGroup.title_native = rawName;
      if (!isJpOnly && !targetGroup.title_english) targetGroup.title_english = titleEnglish || rawName;
      if (titleNative && !targetGroup.title_native) targetGroup.title_native = titleNative;
      if (titleEnglish && !targetGroup.title_english) targetGroup.title_english = titleEnglish;
    }
    const actualHash = cueHash || `${seriesId}_ep${epNum}`;
    if (actualHash) seenCues.add(actualHash);
    const epObj = {
      hash: actualHash,
      title: cueTitle || `Episode ${epNum}`,
      site: "generic",
      known_pct: knownPct,
      last_position_ms: lastPos,
      duration_ms: durMs,
      mined: minedCount,
      minutes: Math.round(durMs / 6e4 * 10) / 10,
      ts: lastWatched ? String(lastWatched) : "",
      completed,
      last_watched_at: lastWatched,
      has_cues: hasCues || Boolean(cueHash),
      episode_number: epNum,
      source_url: sourceUrl
    };
    const existingEp = targetGroup.episodes.find((e) => e.episode_number === epNum);
    if (existingEp) {
      existingEp.last_position_ms = Math.max(existingEp.last_position_ms || 0, epObj.last_position_ms);
      existingEp.duration_ms = Math.max(existingEp.duration_ms || 0, epObj.duration_ms);
      existingEp.mined = Math.max(existingEp.mined || 0, epObj.mined);
      existingEp.completed = Boolean(existingEp.completed || epObj.completed);
      existingEp.has_cues = Boolean(existingEp.has_cues || epObj.has_cues);
      if (!existingEp.source_url && epObj.source_url) existingEp.source_url = epObj.source_url;
      if (!existingEp.known_pct && epObj.known_pct) existingEp.known_pct = epObj.known_pct;
      if (epObj.last_watched_at > (existingEp.last_watched_at || 0)) {
        existingEp.last_watched_at = epObj.last_watched_at;
        existingEp.ts = epObj.ts;
      }
    } else {
      targetGroup.episodes.push(epObj);
    }
  }
  try {
    const cuesRes = await queryTurso(c, `
      SELECT cue_hash, title, series, episode_number, site, media_type, duration_ms, known_pct, updated_at, mined_words_json
      FROM user_episode_cues
      WHERE user_id = ?
      ORDER BY updated_at DESC
    `, [userId]);
    for (const r of cuesRes?.rows || []) {
      const cHash = String(_cellVal(r[0], "") || "");
      if (!cHash || seenCues.has(cHash)) continue;
      const sName = String(_cellVal(r[2], "") || "Anime");
      if (_isTestFixtureSeries(sName)) continue;
      const epNum = Number(_cellVal(r[3], 1)) || 1;
      const site = String(_cellVal(r[4], "generic") || "generic");
      const mediaType = String(_cellVal(r[5], "anime") || "anime");
      const durMs = Number(_cellVal(r[6], 0)) || 0;
      const knownPct = Number(_cellVal(r[7], 0)) || 0;
      const updatedAt = Number(_cellVal(r[8], 0)) || 0;
      const cTitle = String(_cellVal(r[1], "") || "");
      let cMined = 0;
      try {
        const parsedMined = JSON.parse(String(_cellVal(r[9], "[]") || "[]"));
        if (Array.isArray(parsedMined)) cMined = parsedMined.length;
      } catch (_) {
      }
      const cSlug = _normSeriesSlug(sName);
      let targetKey = seriesMap.has(sName) ? sName : cSlug ? slugToKey.get(cSlug) : null;
      if (!targetKey) {
        targetKey = sName;
        if (cSlug) slugToKey.set(cSlug, targetKey);
        seriesMap.set(targetKey, {
          series: sName,
          title_english: sName,
          title_native: "",
          media_type: mediaType,
          poster_url: "",
          synopsis: "",
          episodes: []
        });
      }
      seriesMap.get(targetKey).episodes.push({
        hash: cHash,
        title: cTitle || `Episode ${epNum}`,
        site,
        known_pct: knownPct,
        last_position_ms: 0,
        duration_ms: durMs,
        mined: cMined,
        minutes: Math.round(durMs / 6e4 * 10) / 10,
        ts: updatedAt ? String(updatedAt) : "",
        completed: false,
        last_watched_at: updatedAt,
        has_cues: true,
        episode_number: epNum
      });
    }
  } catch (_) {
  }
  let groups = Array.from(seriesMap.values()).map((g) => {
    const epByNum = /* @__PURE__ */ new Map();
    for (const ep of g.episodes || []) {
      const epNum = Number(ep.episode_number || 1) || 1;
      const prev = epByNum.get(epNum);
      if (!prev) {
        epByNum.set(epNum, { ...ep, episode_number: epNum });
      } else {
        prev.last_position_ms = Math.max(Number(prev.last_position_ms || 0), Number(ep.last_position_ms || 0));
        prev.duration_ms = Math.max(Number(prev.duration_ms || 0), Number(ep.duration_ms || 0));
        prev.minutes = Math.round(prev.duration_ms / 6e4 * 10) / 10;
        prev.completed = Boolean(prev.completed || ep.completed);
        prev.mined = Math.max(Number(prev.mined || 0), Number(ep.mined || 0));
        prev.known_pct = Math.max(Number(prev.known_pct || 0), Number(ep.known_pct || 0));
        if (ep.has_cues && !prev.has_cues) {
          prev.has_cues = true;
          if (ep.hash) prev.hash = ep.hash;
        }
        if (!prev.title || /^Episode \d+$/i.test(prev.title)) {
          if (ep.title) prev.title = ep.title;
        }
      }
    }
    return {
      ...g,
      episodes: Array.from(epByNum.values()).sort((a, b) => a.episode_number - b.episode_number)
    };
  });
  if (!includeUnmined) {
    groups = groups.filter((g) => (g.episodes || []).some((ep) => Number(ep.mined || 0) >= 1));
  }
  if (mediaFilter && mediaFilter !== "all") {
    groups = groups.filter((g) => (g.media_type || "anime").toLowerCase() === mediaFilter);
  }
  return c.json(groups);
});
app.get("/api/link/sessions", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query("limit") || "20", 10) || 20));
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT session_id, episode_key, cue_hash, series, title, site, media_type,
           watch_time_ms, lines_seen, words_mined, gap_words_encountered, updated_at
    FROM user_sessions
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `, [userId, limit]);
  const sessions = (res?.rows || []).map((r) => ({
    session_id: String(_cellVal(r[0], "")),
    episode_key: String(_cellVal(r[1], "")),
    cue_hash: String(_cellVal(r[2], "")),
    series: String(_cellVal(r[3], "")),
    title: String(_cellVal(r[4], "")),
    site: String(_cellVal(r[5], "generic")),
    media_type: String(_cellVal(r[6], "anime")),
    watch_time_ms: Number(_cellVal(r[7], 0)) || 0,
    lines_seen: Number(_cellVal(r[8], 0)) || 0,
    words_mined: Number(_cellVal(r[9], 0)) || 0,
    gap_words_encountered: Number(_cellVal(r[10], 0)) || 0,
    updated_at: Number(_cellVal(r[11], 0)) || 0
  }));
  return c.json(sessions);
});
app.get("/api/link/episodes", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query("limit") || "200", 10) || 200));
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, duration_ms, known_pct, total_lines, updated_at
    FROM user_episode_cues
    WHERE user_id = ?
    ORDER BY updated_at DESC
    LIMIT ?
  `, [userId, limit]);
  const episodes = (res?.rows || []).map((r) => ({
    hash: String(_cellVal(r[0], "")),
    title: String(_cellVal(r[1], "")),
    series: String(_cellVal(r[2], "")),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], "")),
    site: String(_cellVal(r[5], "generic")),
    media_type: String(_cellVal(r[6], "anime")),
    duration_ms: Number(_cellVal(r[7], 0)) || 0,
    known_pct: Number(_cellVal(r[8], 0)) || 0,
    total_lines: Number(_cellVal(r[9], 0)) || 0,
    updated_at: Number(_cellVal(r[10], 0)) || 0
  }));
  return c.json({ episodes });
});
async function _handleGetEpisodeCues(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const cueHash = c.req.param("cue_hash");
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at
    FROM user_episode_cues
    WHERE user_id = ? AND cue_hash = ?
    LIMIT 1
  `, [userId, cueHash]);
  const r = res?.rows?.[0];
  if (!r) return c.json({ error: "Episode not found" }, 404);
  let cues = [];
  let minedWords = [];
  try {
    cues = JSON.parse(String(_cellVal(r[7], "[]") || "[]"));
  } catch (_) {
  }
  try {
    minedWords = JSON.parse(String(_cellVal(r[9], "[]") || "[]"));
  } catch (_) {
  }
  return c.json({
    hash: String(_cellVal(r[0], cueHash)),
    title: String(_cellVal(r[1], "")),
    series: String(_cellVal(r[2], "")),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], "")),
    site: String(_cellVal(r[5], "generic")),
    media_type: String(_cellVal(r[6], "anime")),
    cues,
    duration_ms: Number(_cellVal(r[8], 0)) || 0,
    mined_words: minedWords,
    known_pct: Number(_cellVal(r[10], 0)) || 0,
    total_lines: Number(_cellVal(r[11], 0)) || cues.length,
    updated_at: Number(_cellVal(r[12], 0)) || 0
  });
}
__name(_handleGetEpisodeCues, "_handleGetEpisodeCues");
app.get("/api/link/episodes/:cue_hash/cues", _handleGetEpisodeCues);
app.get("/api/link/cues/:cue_hash", _handleGetEpisodeCues);
app.delete("/api/link/series/:series_name", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param("series_name") || "");
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_anime_progress WHERE user_id = ? AND (series_id = ? OR series_title = ?)`, [userId, seriesName, seriesName]);
  await queryTurso(c, `DELETE FROM user_episode_cues WHERE user_id = ? AND series = ?`, [userId, seriesName]);
  return c.json({ deleted: true, series: seriesName });
});
app.put("/api/link/series/:series_name/category", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param("series_name") || "");
  const body = await c.req.json().catch(() => ({}));
  const mediaType = ["anime", "youtube", "tv"].includes(body?.media_type) ? body.media_type : null;
  if (!mediaType) return c.json({ error: "Invalid media_type" }, 400);
  await initTursoSchema(c);
  await queryTurso(c, `UPDATE user_anime_progress SET media_type = ? WHERE user_id = ? AND (series_id = ? OR series_title = ?)`, [mediaType, userId, seriesName, seriesName]);
  await queryTurso(c, `UPDATE user_episode_cues SET media_type = ? WHERE user_id = ? AND series = ?`, [mediaType, userId, seriesName]);
  return c.json({ series: seriesName, media_type: mediaType, updated: true });
});
app.delete("/api/link/episodes/:cue_hash", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param("cue_hash") || "");
  await initTursoSchema(c);
  const synthMatch = cueHash.match(/^(.+)_ep(\d+)$/);
  if (synthMatch) {
    await queryTurso(
      c,
      `DELETE FROM user_anime_progress WHERE user_id = ? AND (cue_hash = ? OR (cue_hash = '' AND series_id = ? AND episode_number = ?))`,
      [userId, cueHash, synthMatch[1], Number(synthMatch[2])]
    );
  } else {
    const cueMeta = await queryTurso(
      c,
      `SELECT series, episode_number FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
      [userId, cueHash]
    );
    const metaRow = cueMeta.rows?.[0];
    if (metaRow) {
      const mSeries = String(_cellVal(metaRow[0], "") || "");
      const mEp = Number(_cellVal(metaRow[1], 0)) || 0;
      await queryTurso(
        c,
        `DELETE FROM user_anime_progress WHERE user_id = ? AND (cue_hash = ? OR (cue_hash = '' AND series_id = ? AND episode_number = ?))`,
        [userId, cueHash, mSeries, mEp]
      );
    } else {
      await queryTurso(c, `DELETE FROM user_anime_progress WHERE user_id = ? AND cue_hash = ?`, [userId, cueHash]);
    }
  }
  await queryTurso(c, `DELETE FROM user_episode_cues WHERE user_id = ? AND cue_hash = ?`, [userId, cueHash]);
  return c.json({ deleted: true, hash: cueHash });
});
function _normSeriesSlug(str) {
  return String(str || "").trim().toLowerCase().replace(/[\s\-_!?:;.,'"()[\]{}]+/g, "");
}
__name(_normSeriesSlug, "_normSeriesSlug");
var _CONTENT_POS = /* @__PURE__ */ new Set(["\u540D\u8A5E", "\u52D5\u8A5E", "\u5F62\u5BB9\u8A5E", "\u5F62\u72B6\u8A5E", "\u526F\u8A5E"]);
var _EXCLUDED_POS = /* @__PURE__ */ new Set(["\u52A9\u8A5E", "\u52A9\u52D5\u8A5E", "\u88DC\u52A9\u8A18\u53F7", "\u8A18\u53F7", "\u63A5\u982D\u8F9E", "\u63A5\u5C3E\u8F9E", "\u9023\u4F53\u8A5E", "\u611F\u52D5\u8A5E", "\u7A7A\u767D"]);
var _FUNCTION_WORDS = /* @__PURE__ */ new Set([
  "\u3044\u308B",
  "\u3042\u308B",
  "\u3059\u308B",
  "\u306A\u308B",
  "\u3067\u304D\u308B",
  "\u308C\u308B",
  "\u3089\u308C\u308B",
  "\u305B\u308B",
  "\u3055\u305B\u308B",
  "\u306A\u3044",
  "\u305F\u3044",
  "\u3088\u3046",
  "\u3053\u3068",
  "\u3082\u306E",
  "\u3068\u3053\u308D",
  "\u305F\u3081",
  "\u306F\u305A",
  "\u308F\u3051",
  "\u3053\u308C",
  "\u305D\u308C",
  "\u3042\u308C",
  "\u3069\u308C",
  "\u3053\u306E",
  "\u305D\u306E",
  "\u3042\u306E",
  "\u3069\u306E",
  "\u3053\u3053",
  "\u305D\u3053",
  "\u3042\u305D\u3053",
  "\u3069\u3053"
]);
var _LEVEL_PRIORITY = { N5: 1, N4: 2, N3: 3, N2: 4, N1: 5 };
var _JP_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]/;
var _KANJI_CHAR_RE = /[\u4e00-\u9fff]/;
async function _getSeriesMinedCardsFromTurso(c, userId, seriesName) {
  const sNorm = String(seriesName || "").trim().toLowerCase();
  const sSlug = _normSeriesSlug(seriesName);
  const aliases = new Set([sNorm].filter(Boolean));
  const aliasSlugs = new Set([sSlug].filter(Boolean));
  const seriesCueHashes = /* @__PURE__ */ new Set();
  try {
    const cueRows = await queryTurso(
      c,
      `SELECT cue_hash, series FROM user_episode_cues WHERE user_id = ?`,
      [userId]
    );
    for (const r of cueRows?.rows || []) {
      const ch = String(_cellVal(r[0], "") || "").trim();
      const cs = String(_cellVal(r[1], "") || "").trim();
      const csNorm = cs.toLowerCase();
      const csSlug = _normSeriesSlug(cs);
      if (csNorm === sNorm || sSlug && csSlug === sSlug || sNorm && csNorm.includes(sNorm)) {
        if (ch) seriesCueHashes.add(ch.toLowerCase());
        if (csNorm) aliases.add(csNorm);
        if (csSlug) aliasSlugs.add(csSlug);
      }
    }
  } catch (_) {
  }
  try {
    const progRows = await queryTurso(
      c,
      `SELECT series_id, series_title, title_native, title_english, cue_hash FROM user_anime_progress WHERE user_id = ?`,
      [userId]
    );
    for (const r of progRows?.rows || []) {
      const vals = [0, 1, 2, 3].map((i) => String(_cellVal(r[i], "") || "").trim()).filter(Boolean);
      const ch = String(_cellVal(r[4], "") || "").trim();
      const matches = vals.some((v) => {
        const vn = v.toLowerCase();
        const vs = _normSeriesSlug(v);
        return vn === sNorm || sSlug && vs === sSlug || sNorm && vn.includes(sNorm);
      });
      if (matches) {
        for (const v of vals) {
          aliases.add(v.toLowerCase());
          const vs = _normSeriesSlug(v);
          if (vs) aliasSlugs.add(vs);
        }
        if (ch) seriesCueHashes.add(ch.toLowerCase());
      }
    }
  } catch (_) {
  }
  const opRows = await queryTurso(
    c,
    `SELECT payload FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') ORDER BY rowid DESC LIMIT 10000`,
    [userId]
  );
  const matched = [];
  const seenKeys = /* @__PURE__ */ new Set();
  for (const r of opRows?.rows || []) {
    const raw2 = _cellVal(r[0], "");
    if (!raw2) continue;
    let card;
    try {
      card = typeof raw2 === "string" ? JSON.parse(raw2) : raw2;
    } catch (_) {
      continue;
    }
    if (!card || typeof card !== "object") continue;
    const haystacks = [
      card.series,
      card.series_title,
      card.source_url,
      card.source_text,
      card.tags,
      card.notes,
      card.deck_name,
      card.episode_hash,
      card.cue_hash
    ].map((v) => String(v || "").toLowerCase()).filter(Boolean);
    const epHash = String(card.episode_hash || card.cue_hash || "").trim().toLowerCase();
    let isMatch = Boolean(epHash && seriesCueHashes.has(epHash));
    if (!isMatch) {
      for (const h of haystacks) {
        const hSlug = _normSeriesSlug(h);
        for (const a of aliases) {
          if (a && h.includes(a)) {
            isMatch = true;
            break;
          }
        }
        if (isMatch) break;
        for (const as of aliasSlugs) {
          if (as && as.length >= 2 && hSlug.includes(as)) {
            isMatch = true;
            break;
          }
        }
        if (isMatch) break;
        for (const ch of seriesCueHashes) {
          if (ch && h.includes(ch)) {
            isMatch = true;
            break;
          }
        }
        if (isMatch) break;
      }
    }
    if (!isMatch) continue;
    const dedupKey = String(card.id || `${card.expression || ""}|${card.reading || ""}|${card.example_sentence || ""}`);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    matched.push({
      id: card.id,
      expression: card.expression || "",
      reading: card.reading || "",
      meaning: card.meaning || "",
      image: card.image || "",
      audio: card.audio || "",
      example_sentence: card.example_sentence || "",
      source_text: card.source_text || "",
      deck_name: card.deck_name || "Default",
      tags: card.tags || "",
      source_url: card.source_url || "",
      created_at: card.created_at || "",
      sync_status: card.sync_status || "synced"
    });
  }
  return matched;
}
__name(_getSeriesMinedCardsFromTurso, "_getSeriesMinedCardsFromTurso");
app.get("/api/link/series/:series_name/cards", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const seriesName = decodeURIComponent(c.req.param("series_name") || "").trim();
  await initTursoSchema(c);
  const cards = await _getSeriesMinedCardsFromTurso(c, userId, seriesName);
  return c.json(cards);
});
app.get("/api/link/episodes/:cue_hash/inspect", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param("cue_hash") || "").trim();
  const learnerLevel = (c.req.query("learner_level") || "N3").toUpperCase();
  const learnerPri = _LEVEL_PRIORITY[learnerLevel] || 3;
  await initTursoSchema(c);
  let cueRes = await queryTurso(
    c,
    `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, COALESCE(grammar_points_json, '[]')
     FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
    [userId, cueHash]
  );
  let row = cueRes?.rows?.[0];
  let epRecord = {
    hash: cueHash,
    title: row ? String(_cellVal(row[1], "Episode")) : "Episode",
    series: row ? String(_cellVal(row[2], "")) : "",
    episode_number: row ? Number(_cellVal(row[3], 1)) || 1 : 1,
    episode_key: row ? String(_cellVal(row[4], "")) : "",
    site: row ? String(_cellVal(row[5], "generic")) : "generic",
    media_type: row ? String(_cellVal(row[6], "anime")) : "anime",
    duration_ms: row ? Number(_cellVal(row[8], 0)) || 0 : 0,
    known_pct: row ? Number(_cellVal(row[10], 0)) || 0 : 0,
    mined: 0,
    minutes: 0,
    last_position_ms: 0,
    ts: ""
  };
  if (!epRecord.series || !row) {
    try {
      const progRes = await queryTurso(
        c,
        `SELECT series_id, series_title, episode_number, duration_ms, last_position_ms, mined_card_count, poster_url, media_type
         FROM user_anime_progress WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
        [userId, cueHash]
      );
      const pr = progRes?.rows?.[0];
      if (pr) {
        epRecord.series = epRecord.series || String(_cellVal(pr[1], "") || _cellVal(pr[0], "") || "");
        epRecord.episode_number = Number(_cellVal(pr[2], epRecord.episode_number)) || 1;
        epRecord.duration_ms = Number(_cellVal(pr[3], epRecord.duration_ms)) || 0;
        epRecord.last_position_ms = Number(_cellVal(pr[4], 0)) || 0;
        epRecord.mined = Number(_cellVal(pr[5], 0)) || 0;
        epRecord.poster_url = String(_cellVal(pr[6], "") || "");
        epRecord.media_type = String(_cellVal(pr[7], epRecord.media_type)) || "anime";
      }
    } catch (_) {
    }
  }
  if (!row && epRecord.series) {
    try {
      const allSeriesCues = await queryTurso(
        c,
        `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, COALESCE(grammar_points_json, '[]')
         FROM user_episode_cues WHERE user_id = ? AND episode_number = ? ORDER BY total_lines DESC LIMIT 20`,
        [userId, epRecord.episode_number]
      );
      const targetSlug = _normSeriesSlug(epRecord.series);
      for (const candidate of allSeriesCues?.rows || []) {
        const cSeries = String(_cellVal(candidate[2], "") || "");
        const cSlug = _normSeriesSlug(cSeries);
        if (cSeries.toLowerCase() === epRecord.series.toLowerCase() || targetSlug && cSlug && (cSlug === targetSlug || cSlug.includes(targetSlug) || targetSlug.includes(cSlug))) {
          row = candidate;
          epRecord.title = String(_cellVal(row[1], epRecord.title));
          epRecord.known_pct = Number(_cellVal(row[10], epRecord.known_pct)) || 0;
          break;
        }
      }
    } catch (_) {
    }
  }
  let cues = [];
  let minedWords = [];
  let grammarPoints = [];
  if (row) {
    try {
      cues = JSON.parse(String(_cellVal(row[7], "[]") || "[]"));
    } catch (_) {
      cues = [];
    }
    try {
      minedWords = JSON.parse(String(_cellVal(row[9], "[]") || "[]"));
    } catch (_) {
      minedWords = [];
    }
    try {
      grammarPoints = JSON.parse(String(_cellVal(row[13], "[]") || "[]"));
    } catch (_) {
      grammarPoints = [];
    }
  }
  epRecord.minutes = Math.round(epRecord.duration_ms / 6e4 * 10) / 10;
  const minedCards = epRecord.series ? await _getSeriesMinedCardsFromTurso(c, userId, epRecord.series) : [];
  const knownSet = new Set(minedWords.map((w) => String(w || "").trim()).filter(Boolean));
  for (const mc of minedCards) {
    if (mc.expression) knownSet.add(mc.expression);
  }
  const grammarFilterMap = /* @__PURE__ */ new Map();
  try {
    const txInsp = await executeTursoTransaction(c, [
      { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
      { sql: `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.deinflected_text') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') LIMIT 5000`, args: [userId] },
      { sql: `SELECT point_id, mastery_level FROM grammar_reviews WHERE user_id = ?`, args: [userId] }
    ]);
    for (const r of txInsp?.[0]?.rows || []) {
      const w = String(_cellVal(r[0], "") || "").trim();
      if (w) knownSet.add(w);
    }
    for (const r of txInsp?.[1]?.rows || []) {
      const e1 = String(_cellVal(r[0], "") || "").trim();
      const e2 = String(_cellVal(r[1], "") || "").trim();
      if (e1) knownSet.add(e1);
      if (e2) knownSet.add(e2);
    }
    for (const r of txInsp?.[2]?.rows || []) {
      const pid = String(_cellVal(r[0], "") || "").trim();
      const ml = Number(_cellVal(r[1], 0) || 0);
      if (pid) grammarFilterMap.set(pid, ml);
    }
  } catch (_) {
  }
  const filterGrammarList = /* @__PURE__ */ __name((list) => (Array.isArray(list) ? list : []).filter((gp) => {
    const key = String(gp?.pattern_key || gp?.point || gp?.display || "").trim();
    const pt = String(gp?.point || gp?.display || "").trim();
    const ml = grammarFilterMap.get(key) ?? grammarFilterMap.get(pt);
    return ml === void 0 || ml >= 0 && ml < 80;
  }), "filterGrammarList");
  const hasAnnotatedTokens = Array.isArray(cues) && cues.some((q) => Array.isArray(q?.tokens) && q.tokens.length > 0);
  if (Array.isArray(cues) && cues.length > 0 && !hasAnnotatedTokens && c.env?.RENDER_BACKEND_URL) {
    try {
      const renderBase = c.env.RENDER_BACKEND_URL.replace(/\/$/, "");
      const url = new URL(c.req.url);
      const targetUrl = `${renderBase}${url.pathname}${url.search}`;
      const cookies = parseCookies(c.req.header("Cookie") || "");
      const hdrs = new Headers({ Accept: "application/json" });
      const authHdr = c.req.header("Authorization") || (cookies.session ? `Bearer ${cookies.session}` : "");
      if (authHdr) hdrs.set("Authorization", authHdr);
      const rRes = await fetch(targetUrl, { method: "GET", headers: hdrs, signal: AbortSignal.timeout(7e3) });
      if (rRes.ok) {
        const rData = await rRes.json();
        if (rData && rData.cues_available) {
          if (Array.isArray(rData.missed_words)) {
            rData.missed_words = rData.missed_words.filter((mw) => !knownSet.has(String(mw?.word || "").trim()));
          }
          if (Array.isArray(rData.grammar_points)) {
            rData.grammar_points = filterGrammarList(rData.grammar_points);
          }
          return c.json(rData);
        }
      }
    } catch (_) {
    }
  }
  const levelCounts = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, Unranked: 0 };
  const allWordsMap = /* @__PURE__ */ new Map();
  const gapWordsMap = /* @__PURE__ */ new Map();
  for (const cue of Array.isArray(cues) ? cues : []) {
    const cueText = String(cue?.text || "").trim();
    const cueImage = cue?.image || cue?.snapshot || "";
    for (const tok of Array.isArray(cue?.tokens) ? cue.tokens : []) {
      const surface = String(tok?.surface || "").trim();
      if (!surface) continue;
      const posVal = tok?.pos;
      const posHead = Array.isArray(posVal) ? String(posVal[0] || "") : String(posVal || "").split(/[-,]/)[0].trim();
      if (_EXCLUDED_POS.has(posHead) || posHead && !_CONTENT_POS.has(posHead)) continue;
      if (!_JP_CHAR_RE.test(surface)) continue;
      if (surface.length <= 1 && !_KANJI_CHAR_RE.test(surface)) continue;
      const lemma = String(tok?.lemma || surface).trim() || surface;
      if (_FUNCTION_WORDS.has(surface) || _FUNCTION_WORDS.has(lemma)) continue;
      const tokLevel = String(tok?.jlpt_level || tok?.jlpt || "Unranked");
      levelCounts[tokLevel] = (levelCounts[tokLevel] || 0) + 1;
      const reading = String(tok?.reading || tok?.canonical_reading || surface);
      const meaning = String(tok?.meaning || tok?.gloss || "");
      if (!allWordsMap.has(lemma)) {
        allWordsMap.set(lemma, {
          word: lemma,
          reading,
          meaning,
          jlpt: tokLevel,
          frequency: 1,
          context_sentence: cueText,
          image: cueImage
        });
      } else {
        const ex = allWordsMap.get(lemma);
        ex.frequency += 1;
        if (!ex.context_sentence && cueText) ex.context_sentence = cueText;
        if (!ex.image && cueImage) ex.image = cueImage;
      }
      const tokPri = _LEVEL_PRIORITY[tokLevel] || 4;
      const status = String(tok?.status || "").toLowerCase();
      const isGap = !knownSet.has(lemma) && !knownSet.has(surface) && (status === "gap" || status === "should_know" || status === "unknown" || !status && tokPri >= learnerPri);
      if (isGap) {
        if (!gapWordsMap.has(lemma)) {
          gapWordsMap.set(lemma, {
            word: lemma,
            reading,
            meaning,
            jlpt: tokLevel,
            is_known: false,
            frequency: 1,
            context_sentence: cueText,
            image: cueImage
          });
        } else {
          const gx = gapWordsMap.get(lemma);
          gx.frequency += 1;
          if (!gx.context_sentence && cueText) gx.context_sentence = cueText;
          if (!gx.image && cueImage) gx.image = cueImage;
        }
      }
    }
  }
  const totalCounted = Object.values(levelCounts).reduce((a, b) => a + b, 0) || 1;
  const pct = /* @__PURE__ */ __name((k) => Math.round((levelCounts[k] || 0) / totalCounted * 1e3) / 10, "pct");
  const totalRanked = levelCounts.N5 + levelCounts.N4 + levelCounts.N3 + levelCounts.N2 + levelCounts.N1;
  let overallLevel = Array.isArray(cues) && cues.length > 0 ? "N4" : "Unknown";
  if (totalRanked > 0) {
    const r1 = levelCounts.N1 / totalRanked;
    const r2 = levelCounts.N2 / totalRanked;
    const r3 = levelCounts.N3 / totalRanked;
    const r4 = levelCounts.N4 / totalRanked;
    const n2Plus = r1 + r2;
    const n3Plus = n2Plus + r3;
    if (r1 >= 0.15 || n2Plus >= 0.28) overallLevel = "N1";
    else if (n2Plus >= 0.16 || n3Plus >= 0.4) overallLevel = "N2";
    else if (n3Plus >= 0.22 || n3Plus + r4 >= 0.6) overallLevel = "N3";
    else if (n3Plus + r4 >= 0.3 || r4 >= 0.2) overallLevel = "N4";
    else overallLevel = "N5";
  }
  const allWords = Array.from(allWordsMap.values()).sort((a, b) => b.frequency - a.frequency).slice(0, 500);
  const missedWords = Array.from(gapWordsMap.values()).sort((a, b) => b.frequency - a.frequency).slice(0, 200);
  const cuesAvailable = Array.isArray(cues) && cues.length > 0;
  return c.json({
    episode_record: epRecord,
    difficulty: {
      overall_level: overallLevel,
      target_learner_level: learnerLevel,
      n5_pct: pct("N5"),
      n4_pct: pct("N4"),
      n3_pct: pct("N3"),
      n2_pct: pct("N2"),
      n1_pct: pct("N1"),
      unranked_pct: pct("Unranked"),
      unique_words_count: allWordsMap.size
    },
    missed_words: missedWords,
    all_words: allWords,
    grammar_points: filterGrammarList(grammarPoints),
    mined_cards: minedCards,
    target_learner_level: learnerLevel,
    cues_available: cuesAvailable,
    cue_count: Array.isArray(cues) ? cues.length : 0
  });
});
app.get("/api/user/progress/anime", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const seriesIdFilter = (c.req.query("series_id") || "").trim();
  await initTursoSchema(c);
  const sql = seriesIdFilter ? `SELECT series_id, episode_number, last_position_ms, duration_ms, completed, mined_card_count, last_watched_at, poster_url, series_title, title_native, title_english, synopsis, media_type, cue_hash
       FROM user_anime_progress WHERE user_id = ? AND series_id = ? ORDER BY episode_number ASC` : `SELECT series_id, episode_number, last_position_ms, duration_ms, completed, mined_card_count, last_watched_at, poster_url, series_title, title_native, title_english, synopsis, media_type, cue_hash
       FROM user_anime_progress WHERE user_id = ? ORDER BY last_watched_at DESC`;
  const args = seriesIdFilter ? [userId, seriesIdFilter] : [userId];
  const res = await queryTurso(c, sql, args);
  const progress = [];
  for (const r of res?.rows || []) {
    const seriesId = String(_cellVal(r[0], ""));
    const seriesTitle = String(_cellVal(r[8], ""));
    if (_isTestFixtureSeries(seriesId) && _isTestFixtureSeries(seriesTitle)) continue;
    progress.push({
      series_id: seriesId,
      episode_number: Number(_cellVal(r[1], 1)) || 1,
      last_position_ms: Number(_cellVal(r[2], 0)) || 0,
      duration_ms: Number(_cellVal(r[3], 0)) || 0,
      completed: Number(_cellVal(r[4], 0)) || 0,
      mined_card_count: Number(_cellVal(r[5], 0)) || 0,
      last_watched_at: Number(_cellVal(r[6], 0)) || 0,
      poster_url: String(_cellVal(r[7], "") || ""),
      series_title: seriesTitle,
      title_native: String(_cellVal(r[9], "") || ""),
      title_english: String(_cellVal(r[10], "") || ""),
      synopsis: String(_cellVal(r[11], "") || ""),
      media_type: String(_cellVal(r[12], "anime") || "anime"),
      cue_hash: String(_cellVal(r[13], "") || "")
    });
  }
  return c.json({ progress });
});
app.post("/api/user/progress/anime", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const r = await c.req.json().catch(() => ({}));
  if (_isTestFixtureSeries(r?.series_id)) return c.json({ ok: true, persisted: false, test_ignored: true });
  await initTursoSchema(c);
  const nowMs = Date.now();
  const lastWatched = Number(r.last_watched_at || nowMs);
  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      completed = MAX(user_anime_progress.completed, excluded.completed),
      mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      title_native = CASE WHEN excluded.title_native != '' THEN excluded.title_native ELSE user_anime_progress.title_native END,
      title_english = CASE WHEN excluded.title_english != '' THEN excluded.title_english ELSE user_anime_progress.title_english END,
      synopsis = CASE WHEN LENGTH(excluded.synopsis) > LENGTH(user_anime_progress.synopsis) THEN excluded.synopsis ELSE user_anime_progress.synopsis END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId,
    String(r.series_id || "Anime"),
    Number(r.episode_number || 1),
    Number(r.last_position_ms || 0),
    Number(r.duration_ms || 0),
    r.completed ? 1 : 0,
    Number(r.mined_card_count || 0),
    lastWatched,
    String(r.poster_url || ""),
    String(r.series_title || ""),
    String(r.title_native || ""),
    String(r.title_english || ""),
    String(r.synopsis || ""),
    String(r.media_type || "anime"),
    String(r.cue_hash || ""),
    String(r.source_url || "")
  ]);
  return c.json({ ok: true, persisted: true });
});
app.post("/api/user/progress/anime/batch", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const list = Array.isArray(body?.progress) ? body.progress : Array.isArray(body?.anime_progress) ? body.anime_progress : [];
  await initTursoSchema(c);
  const nowMs = Date.now();
  const stmts = [];
  for (const r of list) {
    if (!r || _isTestFixtureSeries(r.series_id)) continue;
    stmts.push({
      sql: `
        INSERT INTO user_anime_progress (
          user_id, series_id, episode_number, last_position_ms, duration_ms,
          completed, mined_card_count, last_watched_at, poster_url,
          series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
          last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
          duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
          completed = MAX(user_anime_progress.completed, excluded.completed),
          mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
          last_watched_at = excluded.last_watched_at,
          poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
          series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
          title_native = CASE WHEN excluded.title_native != '' THEN excluded.title_native ELSE user_anime_progress.title_native END,
          title_english = CASE WHEN excluded.title_english != '' THEN excluded.title_english ELSE user_anime_progress.title_english END,
          synopsis = CASE WHEN LENGTH(excluded.synopsis) > LENGTH(user_anime_progress.synopsis) THEN excluded.synopsis ELSE user_anime_progress.synopsis END,
          media_type = excluded.media_type,
          cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
          source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
      `,
      args: [
        userId,
        String(r.series_id || "Anime"),
        Number(r.episode_number || 1),
        Number(r.last_position_ms || 0),
        Number(r.duration_ms || 0),
        r.completed ? 1 : 0,
        Number(r.mined_card_count || 0),
        Number(r.last_watched_at || nowMs),
        String(r.poster_url || ""),
        String(r.series_title || ""),
        String(r.title_native || ""),
        String(r.title_english || ""),
        String(r.synopsis || ""),
        String(r.media_type || "anime"),
        String(r.cue_hash || ""),
        String(r.source_url || "")
      ]
    });
  }
  if (stmts.length > 0) {
    await executeTursoTransaction(c, stmts);
  }
  return c.json({ ok: true, count: stmts.length });
});
app.post("/api/link/episodes/sync", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const cueHash = String(body?.hash || body?.cue_hash || "").trim();
  if (!cueHash) return c.json({ error: "Bad Request", detail: "Missing cue hash" }, 400);
  const rawCues = Array.isArray(body?.cues) ? body.cues : [];
  if (rawCues.length > 5e3) {
    return c.json({ error: "Payload Too Large", detail: "Subtitle payload exceeds maximum 5000 cues" }, 413);
  }
  const cleanedCues = rawCues.map((q, idx) => {
    const out = {
      i: q?.i ?? idx,
      s: Number(q?.s ?? q?.startTime ?? 0) || 0,
      e: Number(q?.e ?? q?.endTime ?? 0) || 0,
      text: String(q?.text || "").slice(0, 2e3)
    };
    if (q?.image) out.image = q.image;
    if (Array.isArray(q?.tokens) && q.tokens.length > 0) {
      out.tokens = q.tokens.map((t) => ({
        surface: t?.surface || t?.text || "",
        lemma: t?.lemma || t?.surface || "",
        reading: t?.reading || "",
        pos: Array.isArray(t?.pos) ? t.pos[0] || "" : t?.pos || "",
        jlpt_level: t?.jlpt_level || t?.jlpt || "",
        status: t?.status || "unstyled",
        meaning: t?.meaning || t?.gloss || ""
      }));
    }
    return out;
  });
  await initTursoSchema(c);
  let mergedMinedWords = Array.from(new Set((Array.isArray(body?.mined_words) ? body.mined_words : []).filter(Boolean).map(String)));
  try {
    const prevRes = await queryTurso(
      c,
      `SELECT mined_words_json, known_pct FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
      [userId, cueHash]
    );
    const pr = prevRes?.rows?.[0];
    if (pr) {
      try {
        const prevWords = JSON.parse(String(_cellVal(pr[0], "[]") || "[]"));
        if (Array.isArray(prevWords)) {
          mergedMinedWords = Array.from(/* @__PURE__ */ new Set([...prevWords, ...mergedMinedWords]));
        }
      } catch (_) {
      }
    }
  } catch (_) {
  }
  let knownPct = Number(body?.known_pct || 0) || 0;
  if (knownPct <= 0 && cleanedCues.length > 0) {
    const lemmas = /* @__PURE__ */ new Set();
    const knownLemmas = new Set(mergedMinedWords);
    try {
      const kwRes = await queryTurso(c, `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, [userId]);
      for (const r of kwRes?.rows || []) {
        const w = String(_cellVal(r[0], "") || "").trim();
        if (w) knownLemmas.add(w);
      }
    } catch (_) {
    }
    for (const q of cleanedCues) {
      for (const t of q.tokens || []) {
        const lem = String(t.lemma || t.surface || "").trim();
        if (!lem || _EXCLUDED_POS.has(t.pos)) continue;
        if (!_JP_CHAR_RE.test(t.surface || lem)) continue;
        lemmas.add(lem);
        if (t.status === "known" || t.status === "mined") knownLemmas.add(lem);
      }
    }
    if (lemmas.size > 0) {
      let knownCount = 0;
      for (const l of lemmas) if (knownLemmas.has(l)) knownCount++;
      knownPct = Math.round(knownCount / lemmas.size * 1e3) / 10;
    }
  }
  const _parseEpNum = /* @__PURE__ */ __name((explicitVal, titleStr, hashStr) => {
    const num = Number(explicitVal);
    if (Number.isFinite(num) && num > 1) return Math.floor(num);
    for (const src of [String(titleStr || ""), String(hashStr || "")]) {
      const m = src.match(/S\d+E(\d+)/i) || src.match(/(?:episode|ep|e)\s*[-.:]?\s*(\d+)/i) || src.match(/第\s*(\d+)\s*[話回]/) || src.match(/_ep(\d+)/i);
      if (m) {
        const parsed = parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed >= 1) return parsed;
      }
    }
    return Number.isFinite(num) && num >= 1 ? Math.floor(num) : 1;
  }, "_parseEpNum");
  const nowTs = Date.now();
  const epNum = _parseEpNum(body?.episode_number, body?.title, cueHash);
  const seriesName = String(body?.series || body?.title || "Anime");
  const durMs = Number(body?.duration_ms || 0) || 0;
  const cuesJson = JSON.stringify(cleanedCues);
  const minedJson = JSON.stringify(mergedMinedWords);
  const grammarJson = JSON.stringify(Array.isArray(body?.grammar_points) ? body.grammar_points : []);
  await queryTurso(c, `
    INSERT INTO user_episode_cues (
      user_id, cue_hash, title, series, episode_number, episode_key, site, media_type,
      cues_json, duration_ms, mined_words_json, known_pct, total_lines, updated_at, grammar_points_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, cue_hash) DO UPDATE SET
      cues_json = CASE WHEN length(excluded.cues_json) > 2 THEN excluded.cues_json ELSE user_episode_cues.cues_json END,
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE user_episode_cues.title END,
      series = CASE WHEN excluded.series != '' THEN excluded.series ELSE user_episode_cues.series END,
      episode_number = excluded.episode_number,
      episode_key = CASE WHEN excluded.episode_key != '' THEN excluded.episode_key ELSE user_episode_cues.episode_key END,
      duration_ms = MAX(user_episode_cues.duration_ms, excluded.duration_ms),
      mined_words_json = CASE WHEN excluded.mined_words_json != '[]' THEN excluded.mined_words_json ELSE user_episode_cues.mined_words_json END,
      known_pct = CASE WHEN excluded.known_pct > 0.0 THEN excluded.known_pct ELSE user_episode_cues.known_pct END,
      total_lines = MAX(user_episode_cues.total_lines, excluded.total_lines),
      updated_at = excluded.updated_at,
      grammar_points_json = CASE WHEN excluded.grammar_points_json != '[]' THEN excluded.grammar_points_json ELSE COALESCE(user_episode_cues.grammar_points_json, '[]') END
  `, [
    userId,
    cueHash,
    String(body?.title || ""),
    String(body?.series || ""),
    epNum,
    String(body?.episode_key || ""),
    String(body?.site || "generic"),
    String(body?.media_type || "anime"),
    cuesJson,
    durMs,
    minedJson,
    knownPct,
    cleanedCues.length,
    nowTs,
    grammarJson
  ]);
  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      mined_card_count = MAX(user_anime_progress.mined_card_count, excluded.mined_card_count),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId,
    seriesName,
    epNum,
    durMs,
    mergedMinedWords.length,
    nowTs,
    String(body?.poster_url || ""),
    seriesName,
    String(body?.title_native || ""),
    String(body?.title_english || seriesName),
    String(body?.synopsis || ""),
    String(body?.media_type || "anime"),
    cueHash,
    String(body?.source_url || "")
  ]);
  return c.json({
    hash: cueHash,
    title: String(body?.title || ""),
    series: String(body?.series || ""),
    site: String(body?.site || "generic"),
    media_type: String(body?.media_type || "anime"),
    known_pct: knownPct,
    mined: mergedMinedWords.length,
    minutes: Math.round(durMs / 6e4 * 10) / 10,
    duration_ms: durMs,
    has_cues: cleanedCues.length > 0,
    episode_number: epNum,
    cloud_synced: true
  });
});
app.post("/api/link/episodes/:cue_hash/position", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param("cue_hash") || "").trim();
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);
  const nowTs = Date.now();
  let seriesName = String(body?.series || "").trim();
  let epNum = Number(body?.episode_number || 0) || 0;
  if (!seriesName || epNum <= 1) {
    try {
      const cueLookup = await queryTurso(
        c,
        `SELECT series, episode_number FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
        [userId, cueHash]
      );
      const cr = cueLookup?.rows?.[0];
      if (cr) {
        if (!seriesName) seriesName = String(_cellVal(cr[0], "") || "").trim();
        const dbEp = Number(_cellVal(cr[1], 0)) || 0;
        if (epNum <= 1 && dbEp > 1) epNum = dbEp;
      }
    } catch (_) {
    }
  }
  if (!seriesName) seriesName = String(body?.title || "Anime");
  if (epNum <= 1) {
    for (const src of [String(body?.title || ""), cueHash]) {
      const m = src.match(/S\d+E(\d+)/i) || src.match(/(?:episode|ep|e)\s*[-.:]?\s*(\d+)/i) || src.match(/第\s*(\d+)\s*[話回]/) || src.match(/_ep(\d+)/i);
      if (m) {
        const parsed = parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
          epNum = parsed;
          break;
        }
      }
    }
  }
  if (epNum < 1) epNum = 1;
  const posMs = Number(body?.last_position_ms || 0) || 0;
  const durMs = Number(body?.duration_ms || 0) || 0;
  const completed = body?.completed ? 1 : 0;
  await queryTurso(c, `
    INSERT INTO user_anime_progress (
      user_id, series_id, episode_number, last_position_ms, duration_ms,
      completed, mined_card_count, last_watched_at, poster_url,
      series_title, title_native, title_english, synopsis, media_type, cue_hash, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, series_id, episode_number) DO UPDATE SET
      last_position_ms = MAX(user_anime_progress.last_position_ms, excluded.last_position_ms),
      duration_ms = MAX(user_anime_progress.duration_ms, excluded.duration_ms),
      completed = MAX(user_anime_progress.completed, excluded.completed),
      last_watched_at = excluded.last_watched_at,
      poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE user_anime_progress.poster_url END,
      series_title = CASE WHEN excluded.series_title != '' THEN excluded.series_title ELSE user_anime_progress.series_title END,
      media_type = excluded.media_type,
      cue_hash = CASE WHEN excluded.cue_hash != '' THEN excluded.cue_hash ELSE user_anime_progress.cue_hash END,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE user_anime_progress.source_url END
  `, [
    userId,
    seriesName,
    epNum,
    posMs,
    durMs,
    completed,
    nowTs,
    String(body?.poster_url || ""),
    seriesName,
    seriesName,
    String(body?.synopsis || ""),
    String(body?.media_type || "anime"),
    cueHash,
    String(body?.source_url || "")
  ]);
  return c.json({
    hash: cueHash,
    title: String(body?.title || `Episode ${epNum}`),
    series: seriesName,
    site: String(body?.site || "generic"),
    media_type: String(body?.media_type || "anime"),
    last_position_ms: posMs,
    duration_ms: durMs,
    completed: Boolean(completed),
    minutes: Math.round(durMs / 6e4 * 10) / 10,
    known_pct: 0,
    mined: 0,
    episode_number: epNum,
    cloud_synced: true
  });
});
app.post("/api/link/sessions", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);
  const sessionId = String(body?.session_id || body?.id || "").trim() || `${String(body?.cue_hash || body?.episode_key || "session")}_${Date.now()}`;
  const nowTs = Date.now();
  await queryTurso(c, `
    INSERT INTO user_sessions (
      user_id, session_id, episode_key, cue_hash, series, title, site, media_type,
      watch_time_ms, lines_seen, words_mined, gap_words_encountered, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, session_id) DO UPDATE SET
      watch_time_ms = MAX(user_sessions.watch_time_ms, excluded.watch_time_ms),
      lines_seen = MAX(user_sessions.lines_seen, excluded.lines_seen),
      words_mined = MAX(user_sessions.words_mined, excluded.words_mined),
      gap_words_encountered = MAX(user_sessions.gap_words_encountered, excluded.gap_words_encountered),
      updated_at = excluded.updated_at
  `, [
    userId,
    sessionId,
    String(body?.episode_key || ""),
    String(body?.cue_hash || ""),
    String(body?.series || ""),
    String(body?.title || ""),
    String(body?.site || "generic"),
    String(body?.media_type || "anime"),
    Math.max(0, Number(body?.watch_time_ms ?? Number(body?.watch_seconds || 0) * 1e3) || 0),
    Math.max(0, Number(body?.lines_seen || 0) || 0),
    Math.max(0, Number(body?.words_mined || 0) || 0),
    Math.max(0, Number(body?.gap_words_encountered ?? body?.gap_words_seen ?? 0) || 0),
    nowTs
  ]);
  return c.json({ ok: true, session_id: sessionId, cloud_synced: true });
});
app.get("/api/link/episodes/:cue_hash", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const cueHash = decodeURIComponent(c.req.param("cue_hash") || "").trim();
  await initTursoSchema(c);
  const res = await queryTurso(
    c,
    `SELECT cue_hash, title, series, episode_number, episode_key, site, media_type, duration_ms, known_pct, updated_at
     FROM user_episode_cues WHERE user_id = ? AND cue_hash = ? LIMIT 1`,
    [userId, cueHash]
  );
  const r = res?.rows?.[0];
  if (!r) return c.json({ error: "Episode not found" }, 404);
  const durMs = Number(_cellVal(r[7], 0)) || 0;
  return c.json({
    hash: String(_cellVal(r[0], cueHash)),
    title: String(_cellVal(r[1], "")),
    series: String(_cellVal(r[2], "")),
    episode_number: Number(_cellVal(r[3], 1)) || 1,
    episode_key: String(_cellVal(r[4], "")),
    site: String(_cellVal(r[5], "generic")),
    media_type: String(_cellVal(r[6], "anime")),
    duration_ms: durMs,
    known_pct: Number(_cellVal(r[8], 0)) || 0,
    has_cues: true,
    ts: String(_cellVal(r[9], "")),
    minutes: Math.round(durMs / 6e4 * 10) / 10
  });
});
app.get("/api/known-words", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const markedKnown = [];
  const minedWords = [];
  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
    { sql: `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.normalized_expression') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card') AND json_valid(payload) = 1 ORDER BY created_at DESC`, args: [userId] }
  ]);
  const kwRes = txRes?.[0];
  const opRes = txRes?.[1];
  for (const r of kwRes?.rows || []) {
    const w = String(_cellVal(r[0], "") || "").trim();
    if (w) markedKnown.push(w);
  }
  for (const r of opRes?.rows || []) {
    const w = String(_cellVal(r[0], "") || "").trim();
    const normW = String(_cellVal(r[1], "") || "").trim();
    if (w) minedWords.push(w);
    if (normW && normW !== w) minedWords.push(normW);
  }
  const allWords = Array.from(/* @__PURE__ */ new Set([...markedKnown, ...minedWords]));
  c.header("Cache-Control", "no-store");
  return c.json({ words: allWords, marked_known: markedKnown, mined_words: Array.from(new Set(minedWords)) });
});
app.post("/api/known-words/mark", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const word = String(body?.word || "").trim();
  if (!word) return c.json({ error: "Bad Request", detail: "Missing word" }, 400);
  await initTursoSchema(c);
  await queryTurso(
    c,
    `INSERT INTO user_known_words (user_id, word, status, updated_at) VALUES (?, ?, 'known', ?)
     ON CONFLICT (user_id, word) DO UPDATE SET status = 'known', updated_at = excluded.updated_at`,
    [userId, word, Date.now()]
  );
  return c.json({ ok: true, word, status: "known" });
});
app.delete("/api/known-words/mark/:word", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const word = decodeURIComponent(c.req.param("word") || "").trim();
  await initTursoSchema(c);
  await queryTurso(c, `DELETE FROM user_known_words WHERE user_id = ? AND word = ?`, [userId, word]);
  return c.json({ ok: true, word, status: "unknown" });
});
app.post("/api/vocab/inventory/bulk-state", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const expressions = Array.isArray(body?.expressions) ? body.expressions.map((w) => String(w || "").trim()).filter(Boolean) : [];
  const state = String(body?.state || "known").trim().toLowerCase();
  await initTursoSchema(c);
  const nowTs = Date.now();
  const stmts = expressions.slice(0, 200).map((w) => ({
    sql: `INSERT INTO user_known_words (user_id, word, status, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, word) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
    args: [userId, w, state, nowTs]
  }));
  if (stmts.length > 0) await executeTursoTransaction(c, stmts);
  return c.json({ ok: true, updated: stmts.length, state });
});
app.get("/api/cards", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query("limit") || "50", 10) || 50));
  const offset = Math.max(0, parseInt(c.req.query("offset") || "0", 10) || 0);
  const deckFilter = String(c.req.query("deck") || c.req.query("deck_name") || "").trim();
  const searchFilter = String(c.req.query("search") || "").trim().toLowerCase();
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT id, payload, created_at
    FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
    ORDER BY created_at DESC
    LIMIT 1000
  `, [userId]);
  const byExpr = /* @__PURE__ */ new Map();
  for (const r of res?.rows || []) {
    const id = String(_cellVal(r[0], ""));
    let payload = {};
    try {
      payload = JSON.parse(String(_cellVal(r[1], "{}") || "{}"));
    } catch (_) {
    }
    const expr = String(payload?.expression || "").trim();
    if (!expr || /^word_\d+$/i.test(expr) || /^(test_|mock_)/i.test(expr)) continue;
    if (byExpr.has(expr)) continue;
    const cardDeck = String(payload?.deck_name || "Default");
    if (deckFilter && cardDeck !== deckFilter) continue;
    const reading = String(payload?.reading || "");
    const meaning = String(payload?.meaning || "");
    if (searchFilter && !expr.toLowerCase().includes(searchFilter) && !reading.toLowerCase().includes(searchFilter) && !meaning.toLowerCase().includes(searchFilter)) {
      continue;
    }
    byExpr.set(expr, {
      id: payload?.id || id,
      expression: expr,
      reading,
      meaning,
      example_sentence: String(payload?.example_sentence || payload?.sentence || ""),
      example_translation: String(payload?.example_translation || payload?.sentence_translation || ""),
      deck_name: cardDeck,
      jlpt_level: payload?.jlpt_level || null,
      sync_status: payload?.sync_status || "synced",
      created_at: payload?.created_at || String(_cellVal(r[2], "")),
      updated_at: payload?.updated_at || String(_cellVal(r[2], ""))
    });
  }
  const allCards = Array.from(byExpr.values());
  const paged = allCards.slice(offset, offset + limit);
  return c.json({ cards: paged, total: allCards.length, limit, offset });
});
app.get("/api/cards/stats", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `
    SELECT payload
    FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
    LIMIT 1000
  `, [userId]);
  const seen = /* @__PURE__ */ new Set();
  let synced = 0;
  let pending = 0;
  for (const r of res?.rows || []) {
    let payload = {};
    try {
      payload = JSON.parse(String(_cellVal(r[0], "{}") || "{}"));
    } catch (_) {
    }
    const expr = String(payload?.expression || "").trim();
    if (!expr || /^word_\d+$/i.test(expr) || /^(test_|mock_)/i.test(expr) || seen.has(expr)) continue;
    seen.add(expr);
    if (payload?.sync_status === "pending") pending++;
    else synced++;
  }
  const total = seen.size;
  return c.json({ total, total_cards: total, synced, pending, failed: 0, sync_ratio: { synced, pending, failed: 0 } });
});
function _normalizeCardExpr(val) {
  return String(val || "").normalize("NFKC").trim();
}
__name(_normalizeCardExpr, "_normalizeCardExpr");
function _normalizeCardReading(val) {
  return String(val || "").normalize("NFKC").trim().replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 96)).replace(/[\s・]+/g, "");
}
__name(_normalizeCardReading, "_normalizeCardReading");
app.post("/api/cards/save", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const expression = String(body?.expression || "").trim();
  const normExpr = _normalizeCardExpr(expression);
  if (!expression) return c.json({ error: "Bad Request", detail: "Expression is required" }, 400);
  await initTursoSchema(c);
  let deckName = String(body?.deck_name || "").trim();
  if (!deckName || deckName === "Default") {
    try {
      const prefRes = await queryTurso(c, `SELECT anki_deck FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
      const prefDeck = String(_cellVal(prefRes?.rows?.[0]?.[0], "") || "").trim();
      if (prefDeck) deckName = prefDeck;
    } catch (_) {
    }
  }
  if (!deckName) deckName = "Default";
  const dupRes = await queryTurso(c, `
    SELECT id, payload FROM user_op_log
    WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
      AND json_valid(payload) = 1
      AND (
        json_extract(payload, '$.expression') IN (?, ?)
        OR json_extract(payload, '$.normalized_expression') IN (?, ?)
      )
    ORDER BY created_at DESC LIMIT 25
  `, [userId, expression, normExpr, expression, normExpr]);
  const normReqReading = _normalizeCardReading(body?.reading);
  for (const row of dupRes?.rows || []) {
    const existingId = String(_cellVal(row[0], "") || "");
    let existingPayload = {};
    try {
      existingPayload = JSON.parse(String(_cellVal(row[1], "{}") || "{}"));
    } catch (_) {
    }
    const normExistingReading = _normalizeCardReading(existingPayload?.reading);
    const existingDeck = String(existingPayload?.deck_name || deckName).trim();
    if (!normReqReading || !normExistingReading || normReqReading === normExistingReading) {
      return c.json({
        ok: true,
        id: existingId,
        card_id: existingId,
        deck_name: existingDeck || deckName,
        is_duplicate: true,
        status: "already_saved",
        sync_destination: "cloud"
      });
    }
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const cardId = String(body?.id || `cloud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`);
  const payloadObj = {
    ...body,
    id: cardId,
    op_type: "card_save",
    expression,
    reading: String(body?.reading || ""),
    meaning: String(body?.meaning || ""),
    example_sentence: String(body?.example_sentence || body?.sentence || ""),
    example_translation: String(body?.example_translation || body?.sentence_translation || ""),
    deck_name: deckName,
    created_at: body?.created_at || nowIso,
    updated_at: nowIso,
    sync_status: body?.sync_status === "synced" ? "synced" : "pending"
  };
  await queryTurso(c, `
    INSERT INTO user_op_log (id, user_id, op_type, payload, ack, attempts, created_at)
    VALUES (?, ?, 'card_save', ?, 0, 0, ?)
    ON CONFLICT (user_id, id) DO UPDATE SET
      payload = excluded.payload,
      ack = 0,
      created_at = excluded.created_at
  `, [cardId, userId, JSON.stringify(payloadObj), nowIso]);
  return c.json({ ok: true, id: cardId, card_id: cardId, deck_name: deckName, sync_destination: "cloud" });
});
app.get("/api/kanji/seen", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT kanji_char, accuracy_percent, mastery_flags, review_count FROM user_kanji_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT word FROM user_known_words WHERE user_id = ? AND status = 'known'`, args: [userId] },
    { sql: `SELECT json_extract(payload, '$.expression') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') ORDER BY created_at DESC LIMIT 1500`, args: [userId] }
  ]);
  const seen = {};
  const kpRes = txRes?.[0];
  const kwRes = txRes?.[1];
  const cardRes = txRes?.[2];
  const distinctWords = {};
  for (const r of cardRes?.rows || []) {
    const expr = String(_cellVal(r[0], "") || "").trim();
    if (!expr) continue;
    for (const ch of expr) {
      if (_KANJI_CHAR_RE.test(ch)) {
        if (!distinctWords[ch]) distinctWords[ch] = /* @__PURE__ */ new Set();
        distinctWords[ch].add(expr);
      }
    }
  }
  for (const [ch, set] of Object.entries(distinctWords)) {
    seen[ch] = set.size;
  }
  for (const r of kpRes?.rows || []) {
    const ch = String(_cellVal(r[0], "") || "").trim();
    if (!ch) continue;
    const acc = Number(_cellVal(r[1], 0)) || 0;
    const flags = Number(_cellVal(r[2], 0)) || 0;
    const revs = Number(_cellVal(r[3], 0)) || 0;
    const score = flags > 0 || acc >= 80 || revs >= 3 ? 3 : Math.max(1, revs);
    seen[ch] = Math.max(seen[ch] || 0, score);
  }
  for (const r of kwRes?.rows || []) {
    const w = String(_cellVal(r[0], "") || "").trim();
    for (const ch of w) {
      if (_KANJI_CHAR_RE.test(ch)) seen[ch] = Math.max(seen[ch] || 0, 3);
    }
  }
  return c.json({ seen_kanji: seen, total_seen: Object.keys(seen).length });
});
async function _handleGetLearnerSettings(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT anki_deck, learner_level, prefs_json, updated_at FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
  const r = res?.rows?.[0];
  let prefs = {};
  if (r) {
    try {
      prefs = JSON.parse(String(_cellVal(r[2], "{}") || "{}"));
    } catch (_) {
    }
  }
  const ankiDeck = r ? String(_cellVal(r[0], "") || "") : prefs.anki_deck || "";
  const learnerLevel = r ? String(_cellVal(r[1], "N4") || "N4") : prefs.learner_level || "N4";
  const updatedAt = r ? Number(_cellVal(r[3], 0) || 0) : 0;
  return c.json({
    ok: true,
    updated_at: updatedAt,
    learner_level: learnerLevel,
    preferred_deck: ankiDeck,
    preferences: {
      ...prefs,
      anki_deck: ankiDeck,
      learner_level: learnerLevel
    }
  });
}
__name(_handleGetLearnerSettings, "_handleGetLearnerSettings");
app.get("/api/learner/settings", _handleGetLearnerSettings);
app.get("/api/learner", _handleGetLearnerSettings);
async function _handleUpdateLearnerSettings(c, next) {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  const prefs = body?.preferences && typeof body.preferences === "object" ? body.preferences : body;
  await initTursoSchema(c);
  const prevRes = await queryTurso(c, `SELECT anki_deck, learner_level, prefs_json FROM user_preferences WHERE user_id = ? LIMIT 1`, [userId]);
  const prevRow = prevRes?.rows?.[0];
  let mergedPrefs = {};
  if (prevRow) {
    try {
      mergedPrefs = JSON.parse(String(_cellVal(prevRow[2], "{}") || "{}"));
    } catch (_) {
    }
  }
  mergedPrefs = { ...mergedPrefs, ...prefs };
  const ankiDeck = String(prefs?.anki_deck ?? (prevRow ? _cellVal(prevRow[0], "") : "") ?? "").trim();
  const learnerLevel = String(prefs?.learner_level ?? (prevRow ? _cellVal(prevRow[1], "N4") : "N4") ?? "N4").trim();
  await queryTurso(c, `
    INSERT INTO user_preferences (user_id, anki_deck, learner_level, prefs_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      anki_deck = CASE WHEN excluded.anki_deck != '' THEN excluded.anki_deck ELSE user_preferences.anki_deck END,
      learner_level = CASE WHEN excluded.learner_level != '' THEN excluded.learner_level ELSE user_preferences.learner_level END,
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
  `, [userId, ankiDeck, learnerLevel, JSON.stringify(mergedPrefs), Date.now()]);
  return c.json({ ok: true, preferences: { ...mergedPrefs, anki_deck: ankiDeck, learner_level: learnerLevel } });
}
__name(_handleUpdateLearnerSettings, "_handleUpdateLearnerSettings");
app.put("/api/learner/settings", _handleUpdateLearnerSettings);
app.post("/api/learner/settings", _handleUpdateLearnerSettings);
app.put("/api/learner", _handleUpdateLearnerSettings);
app.post("/api/learner", _handleUpdateLearnerSettings);
app.post("/api/user/progress/sync", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  if (auth.user?.is_service || auth.user?.role === "service") {
    return c.json({ error: "Forbidden", message: "Service key cannot mutate user progress" }, 403);
  }
  const userId = auth.user.sub;
  const body = await c.req.json().catch(() => ({}));
  await initTursoSchema(c);
  const eventId = String(body?.event_id || "").trim();
  if (eventId) {
    await queryTurso(c, `CREATE TABLE IF NOT EXISTS user_sync_events (user_id TEXT, event_id TEXT, created_at INTEGER, PRIMARY KEY (user_id, event_id))`);
    const dupRes = await queryTurso(c, `SELECT event_id FROM user_sync_events WHERE user_id = ? AND event_id = ? LIMIT 1`, [userId, eventId]);
    if ((dupRes?.rows || []).length > 0) {
      return c.json({ ok: true, deduplicated: true, event_id: eventId });
    }
  }
  const nowTs = Date.now();
  const stmts = [];
  for (const kp of Array.isArray(body?.kanji_practices) ? body.kanji_practices : []) {
    const ch = String(kp?.kanji_char || kp?.character || "").trim();
    if (!ch) continue;
    stmts.push({
      sql: `INSERT INTO user_kanji_progress (user_id, kanji_char, mastery_flags, accuracy_percent, review_count, last_practiced_at)
            VALUES (?, ?, ?, ?, 1, ?)
            ON CONFLICT (user_id, kanji_char) DO UPDATE SET
              mastery_flags = MAX(user_kanji_progress.mastery_flags, excluded.mastery_flags),
              accuracy_percent = MAX(user_kanji_progress.accuracy_percent, excluded.accuracy_percent),
              review_count = user_kanji_progress.review_count + 1,
              last_practiced_at = excluded.last_practiced_at`,
      args: [userId, ch, Number(kp?.mastery_flags || 0), Number(kp?.accuracy_percent || 0), nowTs]
    });
  }
  for (const vr of Array.isArray(body?.vocab_reviews) ? body.vocab_reviews : []) {
    const vid = String(vr?.vocab_id || vr?.word || "").trim();
    if (!vid) continue;
    stmts.push({
      sql: `INSERT INTO user_vocab_progress (user_id, vocab_id, state, stability, difficulty, reps, lapses, due_at, last_reviewed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (user_id, vocab_id) DO UPDATE SET
              state = excluded.state,
              reps = user_vocab_progress.reps + 1,
              last_reviewed_at = excluded.last_reviewed_at`,
      args: [userId, vid, String(vr?.state || "learning"), Number(vr?.stability || 1), Number(vr?.difficulty || 5), Number(vr?.reps || 1), Number(vr?.lapses || 0), Number(vr?.due_at || nowTs), nowTs]
    });
  }
  for (const gr of Array.isArray(body?.grammar_reviews) ? body.grammar_reviews : []) {
    const pid = String(gr?.point_id || gr?.pattern_key || "").trim();
    if (!pid) continue;
    stmts.push({
      sql: `INSERT INTO user_grammar_progress (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (user_id, point_id) DO UPDATE SET
              mastery_level = MAX(user_grammar_progress.mastery_level, excluded.mastery_level),
              consecutive_correct = MAX(user_grammar_progress.consecutive_correct, excluded.consecutive_correct),
              last_studied_at = MAX(COALESCE(user_grammar_progress.last_studied_at, 0), excluded.last_studied_at)`,
      args: [userId, pid, Number(gr?.mastery_level || 0), Number(gr?.consecutive_correct || 0), Number(gr?.last_studied_at || nowTs)]
    });
  }
  if (eventId) {
    stmts.push({
      sql: `INSERT OR IGNORE INTO user_sync_events (user_id, event_id, created_at) VALUES (?, ?, ?)`,
      args: [userId, eventId, nowTs]
    });
  }
  if (stmts.length > 0) await executeTursoTransaction(c, stmts);
  return c.json({ ok: true, synced: { kanji: (body?.kanji_practices || []).length, vocab: (body?.vocab_reviews || []).length, grammar: (body?.grammar_reviews || []).length } });
});
app.get("/api/user/progress/summary", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const vRes = await queryTurso(c, `SELECT count(*) as total, SUM(CASE WHEN state = 1 THEN 1 ELSE 0 END) as learning, SUM(CASE WHEN state >= 2 THEN 1 ELSE 0 END) as review FROM user_vocab_progress WHERE user_id = ?`, [userId]);
  const kRes = await queryTurso(c, `SELECT count(*) as seen, SUM(CASE WHEN mastery_flags > 0 THEN 1 ELSE 0 END) as mastered FROM user_kanji_progress WHERE user_id = ?`, [userId]);
  const vr = vRes?.rows?.[0] || [];
  const kr = kRes?.rows?.[0] || [];
  return c.json({
    ok: true,
    summary: {
      vocab: {
        total: Number(_cellVal(vr[0], 0)) || 0,
        learning: Number(_cellVal(vr[1], 0)) || 0,
        review: Number(_cellVal(vr[2], 0)) || 0
      },
      kanji: {
        seen: Number(_cellVal(kr[0], 0)) || 0,
        mastered: Number(_cellVal(kr[1], 0)) || 0
      }
    }
  });
});
app.get("/api/user/progress/vocab/due", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT vocab_id, state, stability, due_at FROM user_vocab_progress WHERE user_id = ? LIMIT 50`, [userId]);
  const dueCards = [];
  for (const r of res?.rows || []) {
    const vid = String(_cellVal(r[0], ""));
    let expression = vid;
    let reading = "";
    if (c.env?.NEON_DATABASE_URL) {
      try {
        const neonRes = await fetch("https://neon.tech/sql", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "SELECT id, term, reading FROM vocab WHERE id = $1", params: [vid] })
        }).catch(() => null);
        if (neonRes?.ok) {
          const nd = await neonRes.json().catch(() => ({}));
          const row = nd?.rows?.[0];
          if (row) {
            expression = row.term || expression;
            reading = row.reading || "";
          }
        }
      } catch (_) {
      }
    }
    dueCards.push({
      vocab_id: vid,
      state: Number(_cellVal(r[1], 0)) || 0,
      stability: Number(_cellVal(r[2], 0)) || 0,
      due_at: _cellVal(r[3], null),
      expression,
      reading
    });
  }
  return c.json({ ok: true, count: dueCards.length, due_cards: dueCards });
});
app.get("/api/user/progress/anime/:series_id", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  const seriesId = decodeURIComponent(c.req.param("series_id") || "");
  await initTursoSchema(c);
  const res = await queryTurso(c, `SELECT series_id, episode_number, last_position_ms, completed FROM user_anime_progress WHERE user_id = ? AND series_id = ? ORDER BY episode_number ASC`, [userId, seriesId]);
  const episodes = (res?.rows || []).map((r) => ({
    series_id: String(_cellVal(r[0], seriesId)),
    episode_number: Number(_cellVal(r[1], 1)) || 1,
    last_position_ms: Number(_cellVal(r[2], 0)) || 0,
    completed: Boolean(Number(_cellVal(r[3], 0)))
  }));
  return c.json({ ok: true, series_id: seriesId, episodes });
});
app.get("/api/user/progress/pull", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const userId = auth.user.sub;
  await initTursoSchema(c);
  const txRes = await executeTursoTransaction(c, [
    { sql: `SELECT word, status, updated_at FROM user_known_words WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT kanji_char, mastery_flags, accuracy_percent, review_count, last_practiced_at FROM user_kanji_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT anki_deck, learner_level, prefs_json, updated_at FROM user_preferences WHERE user_id = ? LIMIT 1`, args: [userId] },
    { sql: `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM user_grammar_progress WHERE user_id = ?`, args: [userId] },
    { sql: `SELECT point_id, mastery_level, consecutive_correct, last_studied_at FROM grammar_reviews WHERE user_id = ? AND mastery_level >= 0`, args: [userId] }
  ]);
  const knownWords = (txRes?.[0]?.rows || []).map((r) => ({
    word: String(_cellVal(r[0], "") || "").trim(),
    status: String(_cellVal(r[1], "known") || "known").trim(),
    updated_at: Number(_cellVal(r[2], 0) || 0)
  })).filter((x) => x.word);
  const kanjiPractices = (txRes?.[1]?.rows || []).map((r) => ({
    kanji_char: String(_cellVal(r[0], "") || "").trim(),
    mastery_flags: Number(_cellVal(r[1], 0) || 0),
    accuracy_percent: Number(_cellVal(r[2], 0) || 0),
    review_count: Number(_cellVal(r[3], 0) || 0),
    last_practiced_at: Number(_cellVal(r[4], 0) || 0)
  })).filter((x) => x.kanji_char);
  const prefRow = txRes?.[2]?.rows?.[0];
  let prefs = {};
  if (prefRow) {
    try {
      prefs = JSON.parse(String(_cellVal(prefRow[2], "{}") || "{}"));
    } catch (_) {
    }
  }
  const preferences = prefRow ? {
    ...prefs,
    anki_deck: String(_cellVal(prefRow[0], "") || prefs.anki_deck || ""),
    learner_level: String(_cellVal(prefRow[1], "") || prefs.learner_level || ""),
    updated_at: Number(_cellVal(prefRow[3], 0) || 0)
  } : null;
  const grammarMap = /* @__PURE__ */ new Map();
  for (const rowList of [txRes?.[3]?.rows || [], txRes?.[4]?.rows || []]) {
    for (const r of rowList) {
      const pid = String(_cellVal(r[0], "") || "").trim();
      if (!pid) continue;
      const ml = Number(_cellVal(r[1], 0) || 0);
      const cc = Number(_cellVal(r[2], 0) || 0);
      const ls = Number(_cellVal(r[3], 0) || 0);
      const prev = grammarMap.get(pid);
      if (!prev || ml > prev.mastery_level || cc > prev.consecutive_correct) {
        grammarMap.set(pid, {
          point_id: pid,
          mastery_level: Math.max(prev?.mastery_level || 0, ml),
          consecutive_correct: Math.max(prev?.consecutive_correct || 0, cc),
          last_studied_at: Math.max(prev?.last_studied_at || 0, ls)
        });
      }
    }
  }
  const grammarProgress = Array.from(grammarMap.values());
  return c.json({
    ok: true,
    known_words: knownWords,
    kanji_practices: kanjiPractices,
    grammar_progress: grammarProgress,
    preferences
  });
});
async function _fetchRenderJson(c, method = "GET", bodyText = void 0) {
  const renderBase = (c.env?.RENDER_BACKEND_URL || "https://kiroku-backend-h0lv.onrender.com").replace(/\/$/, "");
  const url = new URL(c.req.url);
  const headers = new Headers(c.req.raw.headers);
  headers.set("Host", new URL(renderBase).host);
  return fetch(`${renderBase}${url.pathname}${url.search}`, {
    method,
    headers,
    body: bodyText
  });
}
__name(_fetchRenderJson, "_fetchRenderJson");
async function _fetchRenderJsonCached(c, ttlSeconds = 300) {
  const renderBase = (c.env?.RENDER_BACKEND_URL || "https://kiroku-backend-h0lv.onrender.com").replace(/\/$/, "");
  const url = new URL(c.req.url);
  const cacheUrl = `${renderBase}${url.pathname}${url.search}`;
  const cacheKeyReq = new Request(cacheUrl, { method: "GET" });
  let edgeCache = null;
  try {
    if (typeof caches !== "undefined" && caches.default) {
      edgeCache = caches.default;
      const hit = await edgeCache.match(cacheKeyReq);
      if (hit) return hit;
    }
  } catch (_) {
  }
  const res = await _fetchRenderJson(c, "GET");
  if (edgeCache && res && res.ok) {
    try {
      const h = new Headers(res.headers);
      h.set("Cache-Control", `public, max-age=${ttlSeconds}`);
      const toCache = new Response(res.clone().body, {
        status: res.status,
        statusText: res.statusText,
        headers: h
      });
      c.executionCtx?.waitUntil(edgeCache.put(cacheKeyReq, toCache));
    } catch (_) {
    }
  }
  return res;
}
__name(_fetchRenderJsonCached, "_fetchRenderJsonCached");
async function _getUserVocabOverlay(c, userId) {
  await initTursoSchema(c);
  const [kwRes, opRes] = await Promise.all([
    queryTurso(c, `SELECT word, status FROM user_known_words WHERE user_id = ?`, [userId]).catch(() => null),
    queryTurso(c, `SELECT json_extract(payload, '$.expression'), json_extract(payload, '$.deinflected_text') FROM user_op_log WHERE user_id = ? AND op_type IN ('card_save', 'save_card') LIMIT 5000`, [userId]).catch(() => null)
  ]);
  const knownMap = /* @__PURE__ */ new Map();
  for (const r of kwRes?.rows || []) {
    const w = String(_cellVal(r[0], "") || "").trim();
    const st = String(_cellVal(r[1], "known") || "known").trim().toLowerCase();
    if (w) knownMap.set(w, st);
  }
  const minedSet = /* @__PURE__ */ new Set();
  for (const r of opRes?.rows || []) {
    const e1 = String(_cellVal(r[0], "") || "").trim();
    const e2 = String(_cellVal(r[1], "") || "").trim();
    if (e1) minedSet.add(e1);
    if (e2) minedSet.add(e2);
  }
  return { knownMap, minedSet };
}
__name(_getUserVocabOverlay, "_getUserVocabOverlay");
function _resolveOverlayWordState(expr, reading, knownMap, minedSet, fallbackState = "unseen") {
  const e = String(expr || "").trim();
  const r = String(reading || "").trim();
  const matched = e && knownMap.get(e) || r && knownMap.get(r);
  if (matched) return matched;
  if (e && minedSet.has(e) || r && minedSet.has(r)) return "learning";
  return fallbackState || "unseen";
}
__name(_resolveOverlayWordState, "_resolveOverlayWordState");
app.get("/api/vocab/inventory", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;
  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: /* @__PURE__ */ new Map(), minedSet: /* @__PURE__ */ new Set() }))
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  const { knownMap, minedSet } = overlay;
  if ((knownMap.size > 0 || minedSet.size > 0) && Array.isArray(data.items)) {
    for (const item of data.items) {
      const expr = String(item?.expression || item?.word || "").trim();
      const reading = String(item?.reading || "").trim();
      item.state = _resolveOverlayWordState(expr, reading, knownMap, minedSet, item.state);
      if (expr && minedSet.has(expr) || reading && minedSet.has(reading)) {
        item.is_mined = true;
      }
    }
  }
  return c.json(data);
});
app.get("/api/vocab-practice/transitive-pairs", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;
  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: /* @__PURE__ */ new Map(), minedSet: /* @__PURE__ */ new Set() }))
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  const { knownMap, minedSet } = overlay;
  const masteryFilter = String(c.req.query("mastery") || "").trim().toLowerCase();
  if (Array.isArray(data.pairs)) {
    const summaryCounts = { both_known: 0, half_known: 0, learning: 0, unseen: 0 };
    const filtered = [];
    for (const pair of data.pairs) {
      const vt = pair?.transitive;
      const vi = pair?.intransitive;
      if (vt) {
        vt.state = _resolveOverlayWordState(vt.expression, vt.reading, knownMap, minedSet, vt.state);
        if (minedSet.has(String(vt.expression || "").trim())) vt.is_mined = true;
      }
      if (vi) {
        vi.state = _resolveOverlayWordState(vi.expression, vi.reading, knownMap, minedSet, vi.state);
        if (minedSet.has(String(vi.expression || "").trim())) vi.is_mined = true;
      }
      const vtState = vt?.state || "unseen";
      const viState = vi?.state || "unseen";
      if (vtState === "known" && viState === "known") pair.pair_mastery = "both_known";
      else if (vtState === "known" || viState === "known") pair.pair_mastery = "half_known";
      else if (vtState === "learning" || viState === "learning" || vt?.is_mined || vi?.is_mined) pair.pair_mastery = "learning";
      else pair.pair_mastery = "unseen";
      summaryCounts[pair.pair_mastery] = (summaryCounts[pair.pair_mastery] || 0) + 1;
      if (!masteryFilter || masteryFilter === "all" || pair.pair_mastery === masteryFilter) {
        filtered.push(pair);
      }
    }
    data.pairs = filtered;
    data.total = filtered.length;
    if (data.summary && typeof data.summary === "object") {
      data.summary = {
        ...data.summary,
        ...summaryCounts
      };
    }
  }
  return c.json(data);
});
app.get("/api/vocab-practice/keigo", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;
  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: /* @__PURE__ */ new Map(), minedSet: /* @__PURE__ */ new Set() }))
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  const { knownMap, minedSet } = overlay;
  if (Array.isArray(data.items)) {
    let mastered = 0;
    let learning = 0;
    let unseen = 0;
    for (const trio of data.items) {
      for (const key of ["sonkeigo", "kenjougo", "teineigo"]) {
        const f = trio?.[key];
        if (f) {
          f.state = _resolveOverlayWordState(f.expression, f.reading, knownMap, minedSet, f.state);
          if (minedSet.has(String(f.expression || "").trim())) f.is_mined = true;
        }
      }
      const sonState = trio?.sonkeigo?.state || "unseen";
      const kenState = trio?.kenjougo?.state || "unseen";
      if (sonState === "known" && kenState === "known") {
        trio.mastery_status = "mastered";
        mastered += 1;
      } else if (sonState === "known" || kenState === "known" || sonState === "learning" || kenState === "learning" || trio?.sonkeigo?.is_mined || trio?.kenjougo?.is_mined) {
        trio.mastery_status = "learning";
        learning += 1;
      } else {
        trio.mastery_status = "unseen";
        unseen += 1;
      }
    }
    if (data.summary && typeof data.summary === "object") {
      data.summary = {
        ...data.summary,
        total_trios: data.items.length,
        mastered,
        learning,
        unseen
      };
    }
  }
  return c.json(data);
});
app.get("/api/vocab-practice/gap-breakdown", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;
  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: /* @__PURE__ */ new Map(), minedSet: /* @__PURE__ */ new Set() }))
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  const { knownMap, minedSet } = overlay;
  if (data.breakdown && typeof data.breakdown === "object") {
    const newCounts = {};
    let totalGaps = 0;
    for (const [cat, arr] of Object.entries(data.breakdown)) {
      const list = Array.isArray(arr) ? arr : [];
      const filtered = [];
      for (const g of list) {
        const expr = String(g?.expression || "").trim();
        const st = _resolveOverlayWordState(expr, g?.reading, knownMap, minedSet, g?.state || "unseen");
        if (st === "known" || minedSet.has(expr)) continue;
        if (st !== "unseen") g.state = st;
        filtered.push(g);
      }
      data.breakdown[cat] = filtered;
      newCounts[cat] = filtered.length;
      totalGaps += filtered.length;
    }
    data.counts = newCounts;
    data.total_gaps = totalGaps;
  }
  return c.json(data);
});
app.get("/api/vocab/gaps", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const userId = auth.user.sub;
  const [renderResp, overlay] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getUserVocabOverlay(c, userId).catch(() => ({ knownMap: /* @__PURE__ */ new Map(), minedSet: /* @__PURE__ */ new Set() }))
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  const { knownMap, minedSet } = overlay;
  if (Array.isArray(data.gaps)) {
    data.gaps = data.gaps.filter((g) => {
      const expr = String(g?.expression || "").trim();
      const st = _resolveOverlayWordState(expr, g?.reading, knownMap, minedSet, "unseen");
      return st !== "known" && !minedSet.has(expr);
    });
    data.total_gaps = data.gaps.length;
  }
  return c.json(data);
});
function _overlayGrammarList(list, grMap) {
  if (!Array.isArray(list) || grMap.size === 0) return;
  for (const p of list) {
    const key = String(p?.pattern_key || p?.point_id || "").trim();
    if (!key || !grMap.has(key)) continue;
    const g = grMap.get(key);
    if (g.mastery_level < 0) {
      p.status = "ignored";
      continue;
    }
    p.mastery_score = g.mastery_level > 1 ? g.mastery_level / 100 : g.mastery_level;
    p.drill_count = Math.max(Number(p.drill_count || 0), g.consecutive_correct);
    p.status = g.mastery_level >= 80 ? "mastered" : g.mastery_level > 0 || g.consecutive_correct > 0 ? "learning" : p.status;
  }
}
__name(_overlayGrammarList, "_overlayGrammarList");
async function _getGrammarReviewMap(c, userId) {
  await initTursoSchema(c);
  const [grRes, ugpRes] = await Promise.all([
    queryTurso(c, `SELECT point_id, mastery_level, consecutive_correct FROM grammar_reviews WHERE user_id = ?`, [userId]).catch(() => null),
    queryTurso(c, `SELECT point_id, mastery_level, consecutive_correct FROM user_grammar_progress WHERE user_id = ?`, [userId]).catch(() => null)
  ]);
  const map = /* @__PURE__ */ new Map();
  for (const rows of [ugpRes?.rows || [], grRes?.rows || []]) {
    for (const r of rows) {
      const pid = String(_cellVal(r[0], "") || "").trim();
      if (!pid) continue;
      const ml = Number(_cellVal(r[1], 0) || 0);
      const cc = Number(_cellVal(r[2], 0) || 0);
      const prev = map.get(pid);
      if (!prev || ml < 0 || ml > prev.mastery_level || cc > prev.consecutive_correct) {
        map.set(pid, {
          mastery_level: ml < 0 ? -1 : Math.max(prev?.mastery_level || 0, ml),
          consecutive_correct: Math.max(prev?.consecutive_correct || 0, cc)
        });
      }
    }
  }
  return map;
}
__name(_getGrammarReviewMap, "_getGrammarReviewMap");
app.get("/api/grammar/points", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => /* @__PURE__ */ new Map())
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data) return next();
  _overlayGrammarList(Array.isArray(data) ? data : data.points || data.items, grMap);
  return c.json(data);
});
app.get("/api/grammar/syllabus", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => /* @__PURE__ */ new Map())
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data) return next();
  _overlayGrammarList(data.points || data.items || data.syllabus, grMap);
  return c.json(data);
});
app.get("/api/grammar/stats", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const [renderResp, grMap] = await Promise.all([
    _fetchRenderJsonCached(c, 300),
    _getGrammarReviewMap(c, auth.user.sub).catch(() => /* @__PURE__ */ new Map())
  ]);
  if (!renderResp.ok) return renderResp;
  const data = await renderResp.json().catch(() => null);
  if (!data || typeof data !== "object") return next();
  if (grMap.size > 0) {
    let mastered = 0;
    let learning = 0;
    for (const g of grMap.values()) {
      if (g.mastery_level >= 80) mastered++;
      else if (g.mastery_level > 0 || g.consecutive_correct > 0) learning++;
    }
    data.mastered = Math.max(Number(data.mastered || 0), mastered);
    data.learning = Math.max(Number(data.learning || 0), learning);
  }
  return c.json(data);
});
app.patch("/api/grammar/points/:patternKey", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return c.json({ error: "Unauthorized", message: "Authentication required" }, 401);
  const patternKey = decodeURIComponent(c.req.param("patternKey") || "").trim();
  const body = await c.req.json().catch(() => ({}));
  const status = String(body?.status || "learning").trim().toLowerCase();
  const rawScore = status === "ignored" ? -1 : Number(body?.mastery_score ?? (status === "mastered" || status === "known" ? 1 : 0.5));
  const masteryLevel = rawScore < 0 ? -1 : rawScore <= 1 ? Math.round(rawScore * 100) : Math.round(rawScore);
  const drillCount = Number(body?.drill_count || 1);
  const nowTs = Date.now();
  await initTursoSchema(c);
  const ops = [
    queryTurso(c, `
      INSERT INTO grammar_reviews (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, point_id) DO UPDATE SET
        mastery_level = excluded.mastery_level,
        consecutive_correct = MAX(grammar_reviews.consecutive_correct, excluded.consecutive_correct),
        last_studied_at = excluded.last_studied_at
    `, [auth.user.sub, patternKey, masteryLevel, drillCount, nowTs])
  ];
  if (masteryLevel >= 0) {
    ops.push(queryTurso(c, `
      INSERT INTO user_grammar_progress (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, point_id) DO UPDATE SET
        mastery_level = MAX(user_grammar_progress.mastery_level, excluded.mastery_level),
        consecutive_correct = MAX(user_grammar_progress.consecutive_correct, excluded.consecutive_correct),
        last_studied_at = excluded.last_studied_at
    `, [auth.user.sub, patternKey, masteryLevel, drillCount, nowTs]).catch(() => null));
  }
  await Promise.all(ops);
  return c.json({ ok: true, pattern_key: patternKey, status, mastery_score: masteryLevel < 0 ? 0 : masteryLevel / 100 });
});
app.post("/api/grammar/drills/verify", async (c, next) => {
  if (!c.env?.TURSO_DATABASE_URL) return next();
  const auth = await authenticateRequest(c);
  if (!auth.authenticated || !auth.user?.sub) return next();
  const rawBody = await c.req.text();
  const renderResp = await _fetchRenderJson(c, "POST", rawBody);
  const data = await renderResp.clone().json().catch(() => null);
  let reqBody = {};
  try {
    reqBody = JSON.parse(rawBody || "{}");
  } catch (_) {
  }
  const patternKey = String(reqBody?.pattern_key || reqBody?.point_id || data?.pattern_key || "").trim();
  if (renderResp.ok && patternKey) {
    const isCorrect = Boolean(data?.correct ?? data?.is_correct ?? true);
    await initTursoSchema(c).catch(() => {
    });
    await queryTurso(c, `
      INSERT INTO grammar_reviews (user_id, point_id, mastery_level, consecutive_correct, last_studied_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, point_id) DO UPDATE SET
        mastery_level = MIN(100, MAX(grammar_reviews.mastery_level, excluded.mastery_level)),
        consecutive_correct = CASE WHEN ? = 1 THEN grammar_reviews.consecutive_correct + 1 ELSE 0 END,
        last_studied_at = excluded.last_studied_at
    `, [auth.user.sub, patternKey, isCorrect ? 50 : 10, isCorrect ? 1 : 0, Date.now(), isCorrect ? 1 : 0]).catch(() => {
    });
  }
  return renderResp;
});
var NEON_DEFAULT_SQL_URL = "https://ep-withered-cake-ar7rbuli.c-4.us-west-2.aws.neon.tech/sql";
async function queryNeon(c, sql, params = []) {
  const neonSqlUrl = c.env?.NEON_SQL_URL || NEON_DEFAULT_SQL_URL;
  const neonConnStr = c.env?.NEON_DATABASE_URL || c.env?.DATABASE_URL || "";
  if (!neonConnStr) return null;
  const headers = {
    "Content-Type": "application/json",
    "Neon-Connection-String": neonConnStr
  };
  const res = await fetch(neonSqlUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ query: sql, params }),
    signal: AbortSignal.timeout(5e3)
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Neon SQL error (${res.status}): ${err}`);
  }
  const data = await res.json();
  return data.rows || [];
}
__name(queryNeon, "queryNeon");
function _decodeNeonBytea(val) {
  if (!val) return null;
  if (val instanceof Uint8Array) return val;
  if (typeof val === "string") {
    if (val.startsWith("\\x") || val.startsWith("\\\\x")) {
      const hex = val.replace(/^\\+x/, "");
      const bytes = new Uint8Array(hex.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return bytes;
    }
    try {
      const bin = atob(val);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch (_) {
      return null;
    }
  }
  return null;
}
__name(_decodeNeonBytea, "_decodeNeonBytea");
async function _decompressContentBlob(blobVal) {
  const bytes = _decodeNeonBytea(blobVal);
  if (!bytes || bytes.length === 0) return null;
  try {
    const ds = new DecompressionStream("deflate");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const out = await new Response(ds.readable).text();
    return JSON.parse(out);
  } catch (_) {
    return null;
  }
}
__name(_decompressContentBlob, "_decompressContentBlob");
function _extractGlossesFromContent(node, out = []) {
  if (node == null) return out;
  if (typeof node === "string") {
    const t = node.trim();
    if (t && !t.startsWith("http") && t !== "JMdict") out.push(t);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) _extractGlossesFromContent(item, out);
    return out;
  }
  if (typeof node === "object") {
    if (node.tag === "rt" || node.tag === "rp" || node.lang === "ja") return out;
    const dataContent = String(node.data?.content || "");
    if (dataContent === "part-of-speech-info" || dataContent === "info-gloss" || dataContent === "examples" || dataContent.startsWith("example") || dataContent === "attribution" || dataContent === "references" || dataContent === "xref" || dataContent === "forms" || dataContent === "notes") {
      return out;
    }
    if (node.content !== void 0) _extractGlossesFromContent(node.content, out);
    else if (typeof node.text === "string") _extractGlossesFromContent(node.text, out);
  }
  return out;
}
__name(_extractGlossesFromContent, "_extractGlossesFromContent");
function _parseJsonArray(raw2) {
  if (!raw2) return [];
  if (Array.isArray(raw2)) return raw2;
  if (typeof raw2 === "string") {
    try {
      const parsed = JSON.parse(raw2);
      return Array.isArray(parsed) ? parsed : [String(raw2)];
    } catch (_) {
      return [raw2];
    }
  }
  return [];
}
__name(_parseJsonArray, "_parseJsonArray");
function _edgeJsonWithCors(c, payload, status = 200, cacheControl = "", extraHeaders = {}) {
  const headers = { "Content-Type": "application/json; charset=utf-8", ...extraHeaders };
  if (cacheControl) headers["Cache-Control"] = cacheControl;
  const origin = c.req.header("origin");
  if (origin && isAllowedOrigin(origin, c.env)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
  }
  return new Response(JSON.stringify(payload), { status, headers });
}
__name(_edgeJsonWithCors, "_edgeJsonWithCors");
async function _matchEdgeCache(c, cacheKeyReq) {
  try {
    if (typeof caches !== "undefined" && caches.default) {
      const cached = await caches.default.match(cacheKeyReq);
      if (cached) {
        const h = new Headers(cached.headers);
        h.set("X-Kiroku-Edge-Cache", "HIT");
        const origin = c.req.header("origin");
        if (origin && isAllowedOrigin(origin, c.env)) {
          h.set("Access-Control-Allow-Origin", origin);
          h.set("Access-Control-Allow-Credentials", "true");
        }
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: h });
      }
    }
  } catch (_) {
  }
  return null;
}
__name(_matchEdgeCache, "_matchEdgeCache");
function _storeEdgeCache(c, cacheKeyReq, payload, ttlSeconds) {
  try {
    if (typeof caches !== "undefined" && caches.default) {
      const toCache = new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": `public, max-age=${ttlSeconds}`
        }
      });
      c.executionCtx?.waitUntil(caches.default.put(cacheKeyReq, toCache));
    }
  } catch (_) {
  }
}
__name(_storeEdgeCache, "_storeEdgeCache");
async function _buildEdgeLookupPayload(c, queryTerm) {
  const q = String(queryTerm || "").trim();
  if (!q) return null;
  const kanjiChars = Array.from(new Set(q.match(/[\u4e00-\u9faf]/g) || [])).slice(0, 6);
  const [termRows, jlptRows, kanjiRows] = await Promise.all([
    queryNeon(
      c,
      `SELECT term, reading, dictionary, score, def_tags, term_tags, content_blob
       FROM terms
       WHERE term = $1 OR reading = $1 OR norm_term = $1 OR norm_reading = $1
       ORDER BY CASE WHEN term = $1 THEN 2 WHEN reading = $1 THEN 1 ELSE 0 END DESC, score DESC
       LIMIT 10`,
      [q]
    ),
    queryNeon(
      c,
      `SELECT word, reading, meanings, level, examples
       FROM jlpt_vocab
       WHERE word = $1 OR reading = $1
       LIMIT 3`,
      [q]
    ),
    kanjiChars.length > 0 ? queryNeon(
      c,
      `SELECT character, onyomi, kunyomi, meanings_json FROM kanji WHERE character = ANY($1)`,
      [kanjiChars]
    ).catch(() => []) : Promise.resolve([])
  ]);
  if ((!termRows || termRows.length === 0) && (!jlptRows || jlptRows.length === 0)) {
    return null;
  }
  const entries = [];
  for (const r of (termRows || []).slice(0, 5)) {
    const content = await _decompressContentBlob(r.content_blob);
    const rawGlosses = _extractGlossesFromContent(content);
    const seen = /* @__PURE__ */ new Set();
    const deduped = [];
    for (const g of rawGlosses) {
      const low = g.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        deduped.push(g);
      }
    }
    const senses = deduped.length > 0 ? deduped.slice(0, 8).map((g, i) => ({ index: i + 1, glosses: [g] })) : [];
    const tags = [
      ...String(r.def_tags || "").split(/\s+/).filter(Boolean),
      ...String(r.term_tags || "").split(/\s+/).filter(Boolean)
    ];
    entries.push({
      dictionary: r.dictionary || "Jitendex",
      term: r.term || q,
      reading: r.reading || "",
      senses,
      tags
    });
  }
  const jRow = jlptRows && jlptRows[0] || null;
  const jlptMeanings = jRow ? _parseJsonArray(jRow.meanings) : [];
  const jlptExamples = jRow ? _parseJsonArray(jRow.examples) : [];
  const ex0 = jlptExamples[0] && typeof jlptExamples[0] === "object" ? jlptExamples[0] : {};
  if (entries.length === 0 && jRow) {
    entries.push({
      dictionary: "JLPT Reference",
      term: jRow.word || q,
      reading: jRow.reading || "",
      senses: jlptMeanings.map((m, i) => ({ index: i + 1, glosses: [String(m)] })),
      tags: jRow.level ? [jRow.level] : []
    });
  }
  const primary = entries[0] || {};
  const primaryExpr = primary.term || jRow?.word || q;
  let resolvedKanjiRows = kanjiRows || [];
  if (resolvedKanjiRows.length === 0) {
    const exprKanji = Array.from(new Set(String(primaryExpr).match(/[\u4e00-\u9faf]/g) || [])).slice(0, 6);
    if (exprKanji.length > 0) {
      resolvedKanjiRows = await queryNeon(
        c,
        `SELECT character, onyomi, kunyomi, meanings_json FROM kanji WHERE character = ANY($1)`,
        [exprKanji]
      ).catch(() => []);
    }
  }
  const primarySenses = primary.senses || [];
  const meaningText = primarySenses.length > 0 ? primarySenses.slice(0, 4).map((s) => (s.glosses || []).join(", ")).filter(Boolean).join("; ") : jlptMeanings.join("; ");
  const kanjiEntries = resolvedKanjiRows.map((k) => ({
    character: k.character,
    onyomi: k.onyomi || "",
    kunyomi: k.kunyomi || "",
    meanings: _parseJsonArray(k.meanings_json)
  }));
  return {
    query: q,
    expression: primary.term || jRow?.word || q,
    reading: primary.reading || jRow?.reading || "",
    meaning: meaningText,
    jlpt_level: jRow?.level || null,
    example_sentence: String(ex0.ja || ""),
    example_translation: String(ex0.en || ""),
    entries,
    kanji: kanjiEntries,
    kanji_entries: kanjiEntries
  };
}
__name(_buildEdgeLookupPayload, "_buildEdgeLookupPayload");
app.get("/api/dictionary/search-english", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const q = String(c.req.query("query") || c.req.query("q") || "").trim();
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "20", 10)), 50);
  if (!q) return _edgeJsonWithCors(c, { entries: [], count: 0 });
  try {
    const hasJapanese = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(q);
    const levelWeights = { N5: 50, N4: 40, N3: 30, N2: 20, N1: 10 };
    const scored = [];
    const seenKeys = /* @__PURE__ */ new Set();
    if (hasJapanese) {
      const prefixLike = `${q}%`;
      const [jlptRows, termRows] = await Promise.all([
        queryNeon(
          c,
          `SELECT word, reading, meanings, level FROM jlpt_vocab
           WHERE word LIKE $1 OR reading LIKE $1 LIMIT 40`,
          [prefixLike]
        ),
        queryNeon(
          c,
          `SELECT term, reading, score, content_blob FROM terms
           WHERE term = $1 OR reading = $1 OR norm_term = $1 OR norm_reading = $1
              OR term LIKE $2 OR reading LIKE $2
           ORDER BY CASE WHEN term = $1 OR reading = $1 THEN 2 ELSE 0 END DESC, score DESC
           LIMIT 30`,
          [q, prefixLike]
        )
      ]);
      for (const r of jlptRows || []) {
        const w = String(r.word || "").trim();
        const rd = String(r.reading || w).trim();
        const key = `${w}|${rd}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const meaningsList = _parseJsonArray(r.meanings);
        const primaryGloss = String(meaningsList[0] || "");
        const lvl = String(r.level || "").toUpperCase();
        let score = levelWeights[lvl] || 0;
        if (w === q || rd === q) score += 200;
        else if (w.startsWith(q) || rd.startsWith(q)) score += 100;
        else score += 30;
        scored.push({
          score,
          term: w,
          expression: w,
          word: w,
          reading: rd,
          senses: [{ glosses: primaryGloss ? [primaryGloss] : [""] }],
          tags: lvl ? [lvl] : [],
          jlpt: lvl || null,
          jlpt_level: lvl || null,
          meaning: primaryGloss,
          meanings: meaningsList
        });
      }
      const termCandidates = (termRows || []).filter((r) => !seenKeys.has(`${r.term}|${r.reading || r.term}`)).slice(0, 15);
      const decompressed = await Promise.all(termCandidates.map((r) => _decompressContentBlob(r.content_blob)));
      for (let i = 0; i < termCandidates.length; i++) {
        const r = termCandidates[i];
        const w = String(r.term || "").trim();
        const rd = String(r.reading || w).trim();
        const key = `${w}|${rd}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const glosses = _extractGlossesFromContent(decompressed[i]).slice(0, 4);
        const primaryGloss = glosses.join("; ");
        let score = Number(r.score || 0) > 0 ? 15 : 5;
        if (w === q || rd === q) score += 190;
        else if (w.startsWith(q) || rd.startsWith(q)) score += 90;
        else score += 20;
        scored.push({
          score,
          term: w,
          expression: w,
          word: w,
          reading: rd,
          senses: [{ glosses: primaryGloss ? [primaryGloss] : [""] }],
          tags: [],
          jlpt: null,
          jlpt_level: null,
          meaning: primaryGloss,
          meanings: glosses
        });
      }
      scored.sort((a, b) => b.score - a.score || a.term.length - b.term.length);
    } else {
      const normQ = q.toLowerCase().replace(/^(to|a|an)\s+/, "");
      const words = normQ.match(/\b[a-z0-9'-]+\b/g) || [];
      if (words.length > 0) {
        const whereSql = words.map((_, idx) => `meanings ILIKE $${idx + 1}`).join(" AND ");
        const params = words.map((w) => `%${w}%`);
        const rows = await queryNeon(
          c,
          `SELECT word, reading, meanings, level FROM jlpt_vocab WHERE ${whereSql} LIMIT 100`,
          params
        );
        const wordRegexes = words.map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
        const qLow = q.toLowerCase();
        for (const r of rows || []) {
          const meaningsList = _parseJsonArray(r.meanings);
          let matched = false;
          let exactGloss = false;
          let startsGloss = false;
          for (const m of meaningsList) {
            const mStr = String(m);
            if (wordRegexes.every((rx) => rx.test(mStr))) {
              matched = true;
              const mLow = mStr.toLowerCase();
              if (mLow === qLow || mLow === `to ${qLow}`) exactGloss = true;
              else if (mLow.startsWith(qLow) || mLow.startsWith(`to ${qLow}`)) startsGloss = true;
            }
          }
          if (!matched) continue;
          const lvl = String(r.level || "").toUpperCase();
          let score = levelWeights[lvl] || 0;
          if (exactGloss) score += 100;
          else if (startsGloss) score += 50;
          const w = String(r.word || "");
          const rd = String(r.reading || w);
          const primaryGloss = String(meaningsList[0] || "");
          scored.push({
            score,
            term: w,
            expression: w,
            word: w,
            reading: rd,
            senses: [{ glosses: primaryGloss ? [primaryGloss] : [""] }],
            tags: lvl ? [lvl] : [],
            jlpt: lvl || null,
            jlpt_level: lvl || null,
            meaning: primaryGloss,
            meanings: meaningsList
          });
        }
        scored.sort((a, b) => b.score - a.score);
      }
    }
    const entries = scored.slice(0, limit).map(({ score, ...rest }) => rest);
    const payload = { entries, count: entries.length };
    _storeEdgeCache(c, c.req.raw, payload, 3600);
    return _edgeJsonWithCors(c, payload, 200, "public, max-age=3600", { "X-Kiroku-Edge-Source": "neon" });
  } catch (err) {
    console.warn("[EdgeSearch] Neon fallback to Render:", err?.message);
    await next();
    c.res.headers.set("X-Kiroku-Edge-Fallback", String(err?.message || "err").slice(0, 120));
    return;
  }
});
app.get("/api/dictionary/lookup", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const q = String(c.req.query("term") || c.req.query("keyword") || "").trim();
  if (!q) return _edgeJsonWithCors(c, { query: "", entries: [], kanji: [] });
  try {
    const payload = await _buildEdgeLookupPayload(c, q);
    if (!payload) return next();
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, "public, max-age=86400", { "X-Kiroku-Edge-Source": "neon" });
  } catch (err) {
    console.warn("[EdgeLookup] Neon fallback to Render:", err?.message);
    await next();
    c.res.headers.set("X-Kiroku-Edge-Fallback", String(err?.message || "err").slice(0, 120));
    return;
  }
});
app.post("/api/capture", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  let body = null;
  try {
    body = await c.req.raw.clone().json();
  } catch (_) {
    return next();
  }
  if (!body || body.auto_save) return next();
  const text = String(body.text || "").trim();
  if (!text) return next();
  const cacheKeyReq = new Request(`https://cache.kiroku.internal/api/capture?term=${encodeURIComponent(text)}`);
  let payload = null;
  const hit = await _matchEdgeCache(c, cacheKeyReq);
  if (hit) {
    try {
      payload = await hit.clone().json();
    } catch (_) {
      return hit;
    }
  }
  try {
    if (!payload) {
      const lookup = await _buildEdgeLookupPayload(c, text);
      if (!lookup) return next();
      payload = {
        expression: lookup.expression,
        reading: lookup.reading,
        meaning: lookup.meaning,
        jlpt_level: lookup.jlpt_level,
        example_sentence: lookup.example_sentence,
        example_translation: lookup.example_translation,
        entries: lookup.entries,
        kanji_entries: lookup.kanji_entries,
        status: "draft"
      };
      _storeEdgeCache(c, cacheKeyReq, payload, 86400);
    }
    if (c.env?.TURSO_DATABASE_URL && payload?.expression) {
      try {
        const auth = await authenticateRequest(c);
        if (auth.authenticated && auth.user?.sub) {
          await initTursoSchema(c);
          const dupRes = await queryTurso(c, `
            SELECT id, payload FROM user_op_log
            WHERE user_id = ? AND op_type IN ('card_save', 'save_card', 'card')
              AND json_extract(payload, '$.expression') = ?
            ORDER BY created_at DESC LIMIT 1
          `, [auth.user.sub, payload.expression]);
          const r = dupRes?.rows?.[0];
          if (r) {
            let existing = {};
            try {
              existing = JSON.parse(String(_cellVal(r[1], "{}") || "{}"));
            } catch (_) {
            }
            payload = {
              ...payload,
              id: existing?.id || String(_cellVal(r[0], "") || ""),
              is_duplicate: true,
              status: "already_saved",
              sync_status: existing?.sync_status || "synced",
              deck_name: existing?.deck_name || payload.deck_name
            };
          }
        }
      } catch (_) {
      }
    }
    return _edgeJsonWithCors(c, payload, 200);
  } catch (err) {
    console.warn("[EdgeCapture] Neon fallback to Render:", err?.message);
    return next();
  }
});
app.get("/api/kanji/details/:character", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const rawChar = decodeURIComponent(c.req.param("character") || "").trim();
  const ch = rawChar ? Array.from(rawChar)[0] : "";
  if (!ch) return _edgeJsonWithCors(c, { error: "Not found" }, 404);
  try {
    const jlptRows = await queryNeon(
      c,
      `SELECT character, level, strokes, grade, freq, onyomi, kunyomi, meanings
       FROM jlpt_kanji WHERE character = $1 LIMIT 1`,
      [ch]
    );
    let payload = null;
    if (jlptRows && jlptRows[0]) {
      const r = jlptRows[0];
      payload = {
        character: r.character,
        level: r.level || null,
        strokes: r.strokes != null ? Number(r.strokes) : null,
        grade: r.grade != null ? Number(r.grade) : null,
        freq: r.freq != null ? Number(r.freq) : null,
        onyomi: _parseJsonArray(r.onyomi),
        kunyomi: _parseJsonArray(r.kunyomi),
        meanings: _parseJsonArray(r.meanings)
      };
    } else {
      const kRows = await queryNeon(
        c,
        `SELECT character, onyomi, kunyomi, stats_json, meanings_json
         FROM kanji WHERE character = $1 LIMIT 1`,
        [ch]
      );
      if (kRows && kRows[0]) {
        const r = kRows[0];
        let stats = {};
        try {
          stats = typeof r.stats_json === "string" ? JSON.parse(r.stats_json) : r.stats_json || {};
        } catch (_) {
        }
        payload = {
          character: r.character,
          level: null,
          strokes: stats.strokes != null ? Number(stats.strokes) : null,
          grade: stats.grade != null ? Number(stats.grade) : null,
          freq: stats.freq != null ? Number(stats.freq) : null,
          onyomi: String(r.onyomi || "").split(/\s+/).filter(Boolean),
          kunyomi: String(r.kunyomi || "").split(/\s+/).filter(Boolean),
          meanings: _parseJsonArray(r.meanings_json)
        };
      }
    }
    if (!payload) return next();
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, "public, max-age=86400", { "X-Kiroku-Edge-Source": "neon" });
  } catch (err) {
    console.warn("[EdgeKanjiDetails] Neon fallback:", err?.message);
    return next();
  }
});
app.get("/api/kanji/browse", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const rawLevel = String(c.req.query("level") || "N3").trim().toUpperCase();
  const targetLevel = rawLevel === "JOYO" ? "JOYO" : /^N[1-5]$/.test(rawLevel) ? rawLevel : "N3";
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "50", 10)), 2500);
  const offset = Math.max(0, parseInt(c.req.query("offset") || "0", 10));
  try {
    const rows = targetLevel === "JOYO" ? await queryNeon(
      c,
      `SELECT character, level, strokes, grade, freq, meanings, COUNT(*) OVER() AS total_count
           FROM jlpt_kanji WHERE grade IS NOT NULL
           ORDER BY grade ASC, freq ASC NULLS LAST LIMIT $1 OFFSET $2`,
      [limit, offset]
    ) : await queryNeon(
      c,
      `SELECT character, level, strokes, grade, freq, meanings, COUNT(*) OVER() AS total_count
           FROM jlpt_kanji WHERE level = $1
           ORDER BY freq ASC NULLS LAST, id ASC LIMIT $2 OFFSET $3`,
      [targetLevel, limit, offset]
    );
    if (!rows) return next();
    const total = rows[0]?.total_count != null ? Number(rows[0].total_count) : 0;
    const kanji = rows.map((r) => ({
      character: r.character,
      level: r.level,
      strokes: r.strokes != null ? Number(r.strokes) : null,
      grade: r.grade != null ? Number(r.grade) : null,
      freq: r.freq != null ? Number(r.freq) : null,
      meanings: _parseJsonArray(r.meanings)
    }));
    const payload = { level: targetLevel, kanji, total };
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, "public, max-age=86400", { "X-Kiroku-Edge-Source": "neon" });
  } catch (err) {
    console.warn("[EdgeKanjiBrowse] Neon fallback:", err?.message);
    return next();
  }
});
app.get("/api/kanji/strokes/:character", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const ch = decodeURIComponent(c.req.param("character") || "").trim();
  if (!ch) return next();
  const cpHex = ch.codePointAt(0)?.toString(16).toLowerCase() || "";
  const cpPadded = cpHex ? cpHex.padStart(5, "0") : "";
  try {
    const rows = await queryNeon(
      c,
      `SELECT svg FROM kanji_strokes WHERE character = $1 OR codepoint = $1 OR codepoint = $2 OR codepoint = $3 LIMIT 1`,
      [ch, cpPadded, cpHex]
    );
    const svg = rows?.[0]?.svg;
    if (!svg) return next();
    const headers = {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=604800",
      "X-Kiroku-Edge-Source": "neon"
    };
    const origin = c.req.header("origin");
    if (origin && isAllowedOrigin(origin, c.env)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    const resp = new Response(svg, { status: 200, headers });
    try {
      if (typeof caches !== "undefined" && caches.default) {
        c.executionCtx?.waitUntil(caches.default.put(c.req.raw, resp.clone()));
      }
    } catch (_) {
    }
    return resp;
  } catch (err) {
    console.warn("[EdgeKanjiStrokes] Neon fallback:", err?.message);
    return next();
  }
});
app.get("/api/kanji/compounds/:character", async (c, next) => {
  if (!c.env?.NEON_DATABASE_URL) return next();
  const hit = await _matchEdgeCache(c, c.req.raw);
  if (hit) return hit;
  const ch = decodeURIComponent(c.req.param("character") || "").trim();
  const limit = Math.min(Math.max(1, parseInt(c.req.query("limit") || "15", 10)), 50);
  if (!ch) return _edgeJsonWithCors(c, { character: "", compounds: [] });
  try {
    const rows = await queryNeon(
      c,
      `SELECT term, reading, score, content_blob FROM terms
       WHERE term LIKE $1 AND length(term) >= 2
       ORDER BY score DESC LIMIT $2`,
      [`%${ch}%`, limit]
    );
    if (!rows) return next();
    const decompressed = await Promise.all(rows.map((r) => _decompressContentBlob(r.content_blob)));
    const compounds = rows.map((r, i) => {
      const glosses = _extractGlossesFromContent(decompressed[i]).slice(0, 4);
      return {
        term: r.term,
        reading: r.reading || "",
        meaning: glosses.join(" \xB7 ") || "Compound definition available",
        score: Number(r.score || 0)
      };
    });
    const payload = { character: ch, compounds };
    _storeEdgeCache(c, c.req.raw, payload, 86400);
    return _edgeJsonWithCors(c, payload, 200, "public, max-age=86400", { "X-Kiroku-Edge-Source": "neon" });
  } catch (err) {
    console.warn("[EdgeKanjiCompounds] Neon fallback:", err?.message);
    return next();
  }
});
app.all("/api/*", async (c) => {
  const renderBase = (c.env?.RENDER_BACKEND_URL || "https://kiroku-backend-h0lv.onrender.com").replace(/\/$/, "");
  const url = new URL(c.req.url);
  const targetUrl = `${renderBase}${url.pathname}${url.search}`;
  const isCacheableGet = c.req.method === "GET" && (url.pathname.startsWith("/api/dictionary/lookup") || url.pathname.startsWith("/api/dictionary/search") || url.pathname.startsWith("/api/dictionary/search-english") || url.pathname.startsWith("/api/vocab/conjugations") || url.pathname.startsWith("/api/vocab/coverage") || url.pathname.startsWith("/api/vocab/daily-word") || url.pathname.startsWith("/api/vocab-practice/categories") || url.pathname.startsWith("/api/grammar/roadmap/") || url.pathname.startsWith("/api/kanji/strokes") || url.pathname.startsWith("/api/kanji/browse") || url.pathname.startsWith("/api/kanji/study-list") || url.pathname.startsWith("/api/kanji/details/") || url.pathname.startsWith("/api/kanji/compounds/"));
  let edgeCache = null;
  try {
    if (isCacheableGet && typeof caches !== "undefined" && caches.default) {
      edgeCache = caches.default;
      const cached = await edgeCache.match(c.req.raw);
      if (cached) {
        const cachedHeaders = new Headers(cached.headers);
        cachedHeaders.set("X-Kiroku-Edge-Cache", "HIT");
        const origin = c.req.header("origin");
        if (origin && isAllowedOrigin(origin, c.env)) {
          cachedHeaders.set("Access-Control-Allow-Origin", origin);
          cachedHeaders.set("Access-Control-Allow-Credentials", "true");
        }
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: cachedHeaders
        });
      }
    }
  } catch (_) {
  }
  const headers = new Headers(c.req.raw.headers);
  headers.set("Host", new URL(renderBase).host);
  headers.set("X-Forwarded-Host", url.host);
  headers.set("X-Forwarded-Proto", url.protocol.replace(":", ""));
  const cookies = parseCookies(c.req.header("Cookie") || "");
  let verifiedCookieSession = null;
  if (!headers.get("Authorization") && cookies.session) {
    const cookieAuth = await authenticateRequest(c);
    if (cookieAuth?.authenticated && cookieAuth.source === "cookie") {
      verifiedCookieSession = cookies.session;
      headers.set("Authorization", `Bearer ${cookies.session}`);
    }
  }
  const clientIp = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for");
  if (clientIp) headers.set("X-Forwarded-For", clientIp);
  const init = {
    method: c.req.method,
    headers,
    redirect: "follow"
  };
  if (!["GET", "HEAD"].includes(c.req.method)) {
    init.body = c.req.raw.body;
    init.duplex = "half";
  }
  try {
    let res = await fetch(targetUrl, init);
    if (res.status === 401 && cookies.session && !verifiedCookieSession && ["GET", "HEAD"].includes(c.req.method)) {
      const cookieAuth = await authenticateRequest(c);
      if (cookieAuth?.authenticated && cookieAuth.source === "cookie" && headers.get("Authorization") !== `Bearer ${cookies.session}`) {
        headers.set("Authorization", `Bearer ${cookies.session}`);
        res = await fetch(targetUrl, { ...init, headers });
      }
    }
    const resHeaders = new Headers(res.headers);
    const origin = c.req.header("origin");
    if (origin && isAllowedOrigin(origin, c.env)) {
      resHeaders.set("Access-Control-Allow-Origin", origin);
      resHeaders.set("Access-Control-Allow-Credentials", "true");
    }
    if (edgeCache && res.status === 200) {
      try {
        const cacheHeaders = new Headers(res.headers);
        if (!cacheHeaders.get("Cache-Control")) {
          cacheHeaders.set("Cache-Control", "public, max-age=300");
        }
        const cacheClone = new Response(res.clone().body, {
          status: res.status,
          statusText: res.statusText,
          headers: cacheHeaders
        });
        c.executionCtx?.waitUntil(edgeCache.put(c.req.raw, cacheClone));
      } catch (_) {
      }
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: resHeaders
    });
  } catch (err) {
    console.error("[Render Proxy Error]", err);
    return c.json({ error: "Backend Gateway Error", detail: err.message }, 502);
  }
});
app.all("*", async (c) => {
  if (c.env?.ASSETS) {
    const res = await c.env.ASSETS.fetch(c.req.raw);
    if (res.status === 404 && (c.req.header("Accept")?.includes("text/html") || !c.req.path.includes("."))) {
      const url = new URL(c.req.url);
      url.pathname = "/index.html";
      return await c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
    }
    return res;
  }
  return c.text("Not Found", 404);
});
async function handleScheduled(event, env, ctx) {
  const renderBase = (env?.RENDER_BACKEND_URL || "https://kiroku-backend-h0lv.onrender.com").replace(/\/$/, "");
  try {
    await fetch(`${renderBase}/api/health`, { signal: AbortSignal.timeout(6e3) });
  } catch (err) {
    console.warn("[Cron] Render keepalive ping:", err.message);
  }
  const cutoffIso = new Date(Date.now() - 14 * 86400 * 1e3).toISOString();
  try {
    const fakeContext = { env };
    await initTursoSchema(fakeContext);
    const result = await queryTurso(
      fakeContext,
      `DELETE FROM user_op_log WHERE ack = 1 AND op_type != 'card_save' AND created_at < ?`,
      [cutoffIso]
    );
    return { status: "ok", pruned: true, cutoff: cutoffIso, result };
  } catch (err) {
    console.warn("[Cron] Auto-pruning error:", err.message);
    return { status: "error", error: err.message };
  }
}
__name(handleScheduled, "handleScheduled");
app.scheduled = handleScheduled;
var index_default = {
  fetch: app.fetch,
  request: /* @__PURE__ */ __name((...args) => app.request(...args), "request"),
  scheduled: handleScheduled
};
export {
  index_default as default,
  handleScheduled
};
//# sourceMappingURL=index.js.map
