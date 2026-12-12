(function () {
  'use strict';

  window.App = window.App || {};

  // 与 electron/app_display_name.js 保持同一份枚举。
  // 只影响展示字符串，内部 app 名仍然是 Project Carminium（userData 路径依赖它）。
  var NAMES = { project: 'Project Carminium', zh: '茜草音乐' };
  var DEFAULT_KEY = 'project';
  var currentName = NAMES[DEFAULT_KEY];

  function normalize(key) {
    return Object.prototype.hasOwnProperty.call(NAMES, key) ? key : DEFAULT_KEY;
  }

  function nameFor(key) {
    return NAMES[normalize(key)];
  }

  function getName() {
    return currentName;
  }

  function apply(key) {
    currentName = nameFor(key);
    var nodes = document.querySelectorAll('[data-app-name]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].textContent = currentName;
    }
    if (document.title !== currentName) document.title = currentName;
    return currentName;
  }

  App.appIdentity = {
    NAMES: NAMES,
    normalize: normalize,
    nameFor: nameFor,
    getName: getName,
    apply: apply,
  };
})();
