// Modified 2026-12-18: keep listener bookkeeping valid across notifications.
const errors = require('./lib/errors')

const EVENTS = Symbol('bare.events.listeners')

class EventListenerEntry {
  constructor(fn, once) {
    this.fn = fn
    this.once = once
    this.fired = false
  }
}

class EventListener {
  constructor() {
    this.list = []
    this.count = 0
  }

  append(ctx, name, fn, once) {
    this.willAdd(ctx, name, fn)

    const l = new EventListenerEntry(fn, once)

    if (this.list.length === 0) this.list = [l]
    else this.list.push(l)
  }

  prepend(ctx, name, fn, once) {
    this.willAdd(ctx, name, fn)

    const l = new EventListenerEntry(fn, once)

    if (this.list.length === 0) this.list = [l]
    else this.list.unshift(l)
  }

  willAdd(ctx, name, fn) {
    // Reserve the entry while notifications can reenter the emitter.
    this.count++
    try {
      ctx._newListener(name, fn)
      ctx.emit('newListener', name, fn) // Emit BEFORE adding
    } catch (err) {
      if (--this.count === 0) delete ctx[EVENTS][name]
      throw err
    }
  }

  remove(ctx, name, fn) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (this.list[i].fn === fn) return this.removeAt(ctx, name, i)
    }
  }

  removeAt(ctx, name, i) {
    const fn = this.list[i].fn

    this.list.splice(i, 1)

    if (--this.count === 0) delete ctx[EVENTS][name]

    ctx._removeListener(name, fn)
    ctx.emit('removeListener', name, fn) // Emit AFTER removing
  }

  removeAll(ctx, name) {
    const list = [...this.list]
    this.list = []

    this.count -= list.length
    if (this.count === 0) delete ctx[EVENTS][name]

    for (let i = list.length - 1; i >= 0; i--) {
      ctx._removeListener(name, list[i].fn)
      ctx.emit('removeListener', name, list[i].fn) // Emit AFTER removing
    }
  }

  emit(ctx, name, ...args) {
    const list = [...this.list]

    for (let i = 0, n = list.length; i < n; i++) {
      const l = list[i]

      if (l.once) {
        // A reentrant emit may already have fired this listener, in which case
        // it must not be fired again.
        if (l.fired) continue

        l.fired = true

        // Remove this entry, rather than the first one with the same listener,
        // as the same listener may have been added more than once.
        const j = this.list.indexOf(l)

        if (j !== -1) this.removeAt(ctx, name, j)
      }

      Reflect.apply(l.fn, ctx, args)
    }

    return list.length > 0
  }
}

function appendListener(ctx, name, fn, once) {
  if (ctx[EVENTS] === undefined) ctx[EVENTS] = Object.create(null)
  const e = ctx[EVENTS][name] || (ctx[EVENTS][name] = new EventListener())
  e.append(ctx, name, fn, once)
  return ctx
}

function prependListener(ctx, name, fn, once) {
  if (ctx[EVENTS] === undefined) ctx[EVENTS] = Object.create(null)
  const e = ctx[EVENTS][name] || (ctx[EVENTS][name] = new EventListener())
  e.prepend(ctx, name, fn, once)
  return ctx
}

function removeListener(ctx, name, fn) {
  if (ctx[EVENTS] === undefined) return ctx
  const e = ctx[EVENTS][name]
  if (e !== undefined) e.remove(ctx, name, fn)
  return ctx
}

function throwUnhandledError(...args) {
  let err

  if (args.length > 0) err = args[0]

  if (err instanceof Error === false) {
    err = errors.UNHANDLED_ERROR(err)

    if (Error.captureStackTrace) Error.captureStackTrace(err, exports.prototype.emit)
  }

  queueMicrotask(() => {
    throw err
  })
}

module.exports = exports = class EventEmitter {
  constructor() {
    this[EVENTS] = undefined
  }

  _newListener(name, fn) {}

  _removeListener(name, fn) {}

  addListener(name, fn) {
    return appendListener(this, name, fn, false)
  }

  addOnceListener(name, fn) {
    return appendListener(this, name, fn, true)
  }

  prependListener(name, fn) {
    return prependListener(this, name, fn, false)
  }

  prependOnceListener(name, fn) {
    return prependListener(this, name, fn, true)
  }

  removeListener(name, fn) {
    return removeListener(this, name, fn)
  }

  on(name, fn) {
    return appendListener(this, name, fn, false)
  }

  once(name, fn) {
    return appendListener(this, name, fn, true)
  }

  off(name, fn) {
    return removeListener(this, name, fn)
  }

  emit(name, ...args) {
    if (name === 'error' && (this[EVENTS] === undefined || this[EVENTS].error === undefined)) {
      throwUnhandledError(...args)
    }

    if (this[EVENTS] === undefined) return false
    const e = this[EVENTS][name]
    return e === undefined ? false : e.emit(this, name, ...args)
  }

  listeners(name) {
    if (this[EVENTS] === undefined) return []
    const e = this[EVENTS][name]
    return e === undefined ? [] : e.list.map((l) => l.fn)
  }

  rawListeners(name) {
    if (this[EVENTS] === undefined) return []
    const e = this[EVENTS][name]
    return e === undefined ? [] : e.list.map((l) => l.fn)
  }

  eventNames() {
    if (this[EVENTS] === undefined) return []
    return Reflect.ownKeys(this[EVENTS])
  }

  listenerCount(name) {
    if (this[EVENTS] === undefined) return 0
    const e = this[EVENTS][name]
    return e === undefined ? 0 : e.list.length
  }

  getMaxListeners() {
    return EventEmitter.defaultMaxListeners
  }

  setMaxListeners(n) {
    return this
  }

  removeAllListeners(name) {
    if (this[EVENTS] === undefined) return this

    if (arguments.length === 0) {
      for (const key of Reflect.ownKeys(this[EVENTS])) {
        if (key === 'removeListener') continue
        this.removeAllListeners(key)
      }
      this.removeAllListeners('removeListener')
    } else {
      const e = this[EVENTS][name]
      if (e !== undefined) e.removeAll(this, name)
    }
    return this
  }
}

exports.EventEmitter = exports

exports.errors = errors

exports.defaultMaxListeners = 10

exports.on = function on(emitter, name, opts = {}) {
  const { signal } = opts

  if (signal && signal.aborted) {
    throw errors.OPERATION_ABORTED(signal.reason)
  }

  let error = null
  let done = false

  const events = []
  const promises = []

  if (name !== 'error') emitter.on('error', onerror)

  if (signal) signal.addEventListener('abort', onabort)

  emitter.on(name, onevent)

  return {
    next() {
      if (events.length) {
        return Promise.resolve({ value: events.shift(), done: false })
      }

      if (error) {
        const err = error

        error = null

        return Promise.reject(err)
      }

      if (done) return onclose()

      return new Promise((resolve, reject) => promises.push({ resolve, reject }))
    },

    return() {
      return onclose()
    },

    throw(err) {
      return onerror(err)
    },

    [Symbol.asyncIterator]() {
      return this
    }
  }

  function onevent(...args) {
    if (promises.length) {
      promises.shift().resolve({ value: args, done: false })
    } else {
      events.push(args)
    }
  }

  function onerror(err) {
    if (promises.length) {
      promises.shift().reject(err)
    } else {
      error = err
    }

    return onclose()
  }

  function onabort() {
    return onerror(errors.OPERATION_ABORTED(signal.reason))
  }

  function onclose() {
    emitter.off(name, onevent)

    if (name !== 'error') emitter.off('error', onerror)

    if (signal) signal.removeEventListener('abort', onabort)

    done = true

    const result = { done: true }

    while (promises.length) promises.shift().resolve(result)

    return Promise.resolve(result)
  }
}

exports.once = function once(emitter, name, opts = {}) {
  const { signal } = opts

  if (signal && signal.aborted) {
    return Promise.reject(errors.OPERATION_ABORTED(signal.reason))
  }

  return new Promise((resolve, reject) => {
    if (name !== 'error') emitter.on('error', onerror)

    if (signal) signal.addEventListener('abort', onabort)

    emitter.once(name, onevent)

    function onevent(...args) {
      if (name !== 'error') emitter.off('error', onerror)

      if (signal) signal.removeEventListener('abort', onabort)

      resolve(args)
    }

    function onerror(err) {
      emitter.off(name, onevent)

      if (name !== 'error') emitter.off('error', onerror)

      if (signal) signal.removeEventListener('abort', onabort)

      reject(err)
    }

    function onabort() {
      onerror(errors.OPERATION_ABORTED(signal.reason))
    }
  })
}

exports.forward = function forward(from, to, names, opts = {}) {
  if (Array.isArray(names) === false) names = [names]

  const { emit = to.emit.bind(to) } = opts

  const listeners = names.map(
    (name) =>
      function onevent(...args) {
        emit(name, ...args)
      }
  )

  for (let i = 0, n = names.length; i < n; i++) {
    if (to.listenerCount(names[i]) > 0) from.on(names[i], listeners[i])
  }

  to.on('newListener', (name) => {
    const i = names.indexOf(name)

    if (i !== -1 && to.listenerCount(name) === 0) {
      from.on(name, listeners[i])
    }
  }).on('removeListener', (name) => {
    const i = names.indexOf(name)

    if (i !== -1 && to.listenerCount(name) === 0) {
      from.off(name, listeners[i])
    }
  })
}

exports.listenerCount = function listenerCount(emitter, name) {
  return emitter.listenerCount(name)
}

exports.getMaxListeners = function getMaxListeners(emitter) {
  if (typeof emitter.getMaxListeners === 'function') {
    return emitter.getMaxListeners()
  }

  return exports.defaultMaxListeners
}

exports.setMaxListeners = function setMaxListeners(n, ...emitters) {
  if (emitters.length === 0) exports.defaultMaxListeners = n
  else {
    for (const emitter of emitters) {
      if (typeof emitter.setMaxListeners === 'function') {
        emitter.setMaxListeners(n)
      }
    }
  }
}
