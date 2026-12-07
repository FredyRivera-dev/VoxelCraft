const disposers = [];

export function listen(target, type, handler, options) {
  target.addEventListener(type, handler, options);
  disposers.push(() => target.removeEventListener(type, handler, options));
}

export function disposeListeners() {
  while (disposers.length) disposers.pop()();
}
