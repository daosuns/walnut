/*
 * «Горішок» — логіка сторінки.
 *
 * Передбачення обирає сторінка (texts.js → predictions).
 * Урок і курси приходять із сервера (Google Apps Script) лише після форми.
 */
(function () {
  'use strict';

  var T = window.TEXTS || {};
  var CONFIG = window.CONFIG || {};
  var STORAGE_KEY = 'hrme-walnut-2027';
  var REQUEST_TIMEOUT_MS = 20000;

  // Разом до 2 секунд: тремтить, розходиться, розгортається папірець.
  var SHAKE_MS = 620;
  var PAPER_AFTER_OPEN_MS = 230;

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function $(id) { return document.getElementById(id); }
  function each(list, fn) { Array.prototype.forEach.call(list, fn); }
  function all(selector) { return document.querySelectorAll(selector); }

  var body = document.body;
  var stage = $('stage');
  var fx = $('fx');
  var form = $('form');
  var submitBtn = $('submitBtn');
  var giftBtn = $('giftBtn');

  var memory = load();       // { token, name, seen: [номери показаних передбачень] }
  var prediction = '';       // текст передбачення, яке випало
  var visit = null;          // Promise відповіді info для людини, яка вже лишала контакти

  /* ------------------------------------------------------------ Тексти */

  function fill(text, values) {
    return String(text || '').replace(/\{(\w+)\}/g, function (m, key) {
      return values.hasOwnProperty(key) ? values[key] : m;
    });
  }

  /** Нерозривні пробіли: рядок не починається з «—» і не закінчується коротким словом. */
  function tidy(text) {
    return String(text || '').replace(/ —/g, '\u00a0—')
      .replace(/(^|[\s«])([а-яіїєґ]{1,2}) (?=\S)/gi, '$1$2\u00a0');
  }

  function applyTexts() {
    each(all('[data-t]'), function (el) {
      var text = T[el.getAttribute('data-t')];
      if (typeof text === 'string') el.textContent = tidy(text);
    });
    each(all('[data-ph]'), function (el) {
      el.placeholder = T[el.getAttribute('data-ph')] || '';
    });
    each(all('[data-link]'), function (el) { linkify(el, T[el.getAttribute('data-link')]); });
    each(all('.nut'), function (el) {
      el.setAttribute('aria-label', (T.nutLabel || '') + ' ' + el.getAttribute('data-nut'));
    });
  }

  /** Текст, у якому адреса https://… стає посиланням. */
  function linkify(el, text) {
    el.textContent = '';
    tidy(text).split(/(https?:\/\/\S+)/).forEach(function (part) {
      if (!/^https?:\/\//.test(part)) { el.appendChild(document.createTextNode(part)); return; }
      var a = document.createElement('a');
      a.href = part;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = part;
      el.appendChild(a);
    });
  }

  /* -------------------------------------------------- Памʼять у браузері */

  function load() {
    var data = null;
    try { data = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) {
      /* інкогніто або вбудований браузер — працюємо без памʼяті */
    }
    data = data && typeof data === 'object' ? data : {};
    return {
      token: typeof data.token === 'string' ? data.token : '',
      name: typeof data.name === 'string' ? data.name : '',
      seen: Array.isArray(data.seen) ? data.seen : []
    };
  }

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(memory)); } catch (e) { /* див. вище */ }
  }

  /* --------------------------------------------------------------- API */

  function api(payload) {
    if (!/^https?:\/\//.test(CONFIG.API_URL || '')) {
      console.error('config.js: вставте адресу вебзастосунку Apps Script у API_URL');
      return Promise.reject(new Error('API_URL is not configured'));
    }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, REQUEST_TIMEOUT_MS);
    // text/plain — «простий» запит без CORS preflight, Apps Script його приймає.
    return fetch(CONFIG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function hasGift(res) { return !!(res && res.lesson && res.course && res.course.title); }

  /** Звідки прийшла людина: ?utm_source=tgbot | tgchannel | linkedin | facebook | email */
  function getSource() {
    var m = /[?&]utm_source=([^&#]*)/i.exec(location.search);
    if (!m) return '';
    try { return decodeURIComponent(m[1]).trim().toLowerCase().slice(0, 40); } catch (e) { return ''; }
  }

  /* ------------------------------------------------------------- Екрани */

  function view() { return body.getAttribute('data-view'); }

  function setView(name, focusId) {
    body.setAttribute('data-view', name);
    body.classList.remove('is-cracking');
    window.scrollTo(0, 0);
    if (focusId) $(focusId).focus({ preventScroll: true });
  }

  function setBusy(btn, busy) {
    btn.disabled = busy;
    btn.classList.toggle('is-busy', busy);
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function showClosed() { setView('closed'); }

  /* -------------------------------------------------------- Передбачення */

  /** Випадкове передбачення з тих, яких людина ще не бачила. */
  function nextPrediction() {
    var list = T.predictions || [];
    var seen = memory.seen.filter(function (n, i, arr) {
      return typeof n === 'number' && n >= 0 && n < list.length && arr.indexOf(n) === i;
    });
    var last = seen[seen.length - 1];
    var pool = list.map(function (_, i) { return i; }).filter(function (i) { return seen.indexOf(i) < 0; });
    if (!pool.length) {
      // Побачили всі — починаємо коло спочатку, але без повтору двічі поспіль.
      seen = [];
      pool = list.map(function (_, i) { return i; }).filter(function (i) { return i !== last || list.length === 1; });
    }
    var index = pool[Math.floor(Math.random() * pool.length)];
    seen.push(index);
    memory.seen = seen;
    save();
    return list[index] || '';
  }

  /** Зсуває горіх так, щоб його середина була в x, а верх — у y. */
  function moveTo(h, x, y) {
    h.style.setProperty('--dx', (x - (h.offsetLeft + h.offsetWidth / 2)) + 'px');
    h.style.setProperty('--dy', (y - h.offsetTop) + 'px');
  }

  function crackNut(button) {
    if (view() !== 'nuts' || body.classList.contains('is-cracking')) return;
    body.classList.add('is-cracking');

    var hang = button.closest('.hang');
    each(all('.nut'), function (b) { b.disabled = true; });

    // Вибраний горіх переходить на середину.
    var stageW = stage.clientWidth;
    var topY = document.querySelector('.hang-1').offsetTop;
    var sides = [-0.04, 1.04]; // інші два відступають до країв
    each(all('.hang'), function (h) {
      if (h === hang) return;
      moveTo(h, sides.shift() * (stageW - h.offsetWidth) + h.offsetWidth / 2, topY - 26);
      h.classList.add('is-away');
      if (!sides.length) h.classList.add('to-right');
    });
    moveTo(hang, stageW / 2, topY);
    hang.classList.add('is-chosen');
    if (!reduceMotion) hang.classList.add('is-shaking');

    // Папірець починається з середини горіха.
    var paper = $('paper');
    paper.style.setProperty('--stage-h', stage.offsetHeight + 'px');
    paper.style.setProperty('--paper-top', (topY + hang.offsetHeight * 0.88) + 'px');

    prediction = nextPrediction();
    $('paperText').textContent = tidy(prediction);
    chooseForm();

    wait(reduceMotion ? 0 : SHAKE_MS).then(function () {
      if (view() !== 'nuts') return;
      hang.classList.remove('is-shaking');
      hang.classList.add('is-open');
      burst(stageW / 2, topY + hang.offsetHeight * 0.6, hang.offsetWidth);
      return wait(reduceMotion ? 0 : PAPER_AFTER_OPEN_MS).then(function () {
        if (view() !== 'nuts') return;
        paper.classList.add('unfurl');
        setView('prediction', 'paper');
      });
    });
  }

  each(all('.nut'), function (button) {
    button.addEventListener('click', function () { crackNut(button); });
  });

  function rand(a, b) { return a + Math.random() * (b - a); }

  function burst(x, y, size) {
    if (reduceMotion) return;
    var colors = ['#ffd51e', '#fff3b0', '#ffffff', '#ffe066'];
    for (var i = 0; i < 34; i++) {
      var angle = rand(0, Math.PI * 2);
      var dist = rand(size * 0.6, size * 1.45);
      var s = document.createElement('span');
      s.className = 'spark' + (i % 3 ? ' star' : '');
      s.style.left = x + 'px';
      s.style.top = y + 'px';
      s.style.setProperty('--dx', Math.cos(angle) * dist + 'px');
      s.style.setProperty('--dy', Math.sin(angle) * dist + 'px');
      s.style.setProperty('--s', rand(6, i % 3 ? 20 : 9) + 'px');
      s.style.setProperty('--c', colors[i % colors.length]);
      s.style.setProperty('--t', rand(0.7, 1.1) + 's');
      s.style.setProperty('--delay', rand(0, 0.12) + 's');
      s.style.setProperty('--r', rand(-180, 180) + 'deg');
      fx.appendChild(s);
    }
    setTimeout(function () { fx.textContent = ''; }, 1600);
  }

  /* ------------------------------- Людина вже лишала контакти в цьому браузері */

  /** Знайомій людині замість форми показуємо лише кнопку. */
  function chooseForm() {
    form.hidden = !!memory.token;
    $('known').hidden = !memory.token;
  }

  giftBtn.addEventListener('click', function () {
    $('giftError').textContent = '';
    setBusy(giftBtn, true);
    (visit || askServer()).then(function (res) {
      setBusy(giftBtn, false);
      if (view() !== 'prediction') return;
      if (hasGift(res.lead)) {
        showGift(res.lead);
      } else {
        // Рядка з таким токеном у таблиці вже немає — просимо контакти знову.
        memory.token = '';
        save();
        chooseForm();
      }
    }, function () {
      setBusy(giftBtn, false);
      $('giftError').textContent = T.errorServer || '';
    });
  });

  /** Чи відкрита ще сторінка; для людини з токеном — одразу її урок і курс. */
  function askServer() {
    var request = api(memory.token ? { action: 'info', token: memory.token } : { action: 'info' }).then(function (res) {
      if (!res || (res.status !== 'open' && res.status !== 'closed')) throw new Error('info: ' + (res && res.status));
      if (res.status === 'closed' && view() !== 'gift') showClosed();
      return res;
    });
    visit = request;
    request.then(null, function (err) {
      console.error(err);
      if (visit === request) visit = null; // наступне натискання спробує ще раз
    });
    return request;
  }

  /* -------------------------------------------------------------- Форма */

  var EMAIL_RE = /^[^\s@=+\-][^\s@]*@[^\s@]+\.[^\s@.]{2,}$/;

  function validPhone(raw) {
    if (!raw || raw.length > 30 || !/^\+?[\d\s().\-]+$/.test(raw)) return false;
    var count = raw.replace(/\D/g, '').length;
    return count >= 10 && count <= 15;
  }

  function hasLetter(s) { return s.toLowerCase() !== s.toUpperCase(); }

  function readForm() {
    var goal = form.querySelector('input[name="goal"]:checked');
    return {
      name: $('name').value.replace(/\s+/g, ' ').trim(),
      email: $('email').value.replace(/\s+/g, '').toLowerCase(),
      phone: $('phone').value.trim(),
      goal: goal ? goal.value : '',
      consent: $('consent').checked,
      hp: $('website').value
    };
  }

  function validate(d) {
    var errors = [];
    if (!hasLetter(d.name)) errors.push('name');
    if (!EMAIL_RE.test(d.email) || d.email.length > 254) errors.push('email');
    if (!validPhone(d.phone)) errors.push('phone');
    if (!d.goal) errors.push('goal');
    if (!d.consent) errors.push('consent');
    return errors;
  }

  var FIELD_ERRORS = { name: 'errorName', email: 'errorEmail', phone: 'errorPhone', goal: 'errorGoal', consent: 'errorConsent' };

  function setFieldError(name, on) {
    $(name + '-err').textContent = on ? T[FIELD_ERRORS[name]] : '';
    $(name).setAttribute('aria-invalid', on ? 'true' : 'false');
  }

  function showFieldErrors(list) {
    Object.keys(FIELD_ERRORS).forEach(function (name) { setFieldError(name, list.indexOf(name) >= 0); });
    if (!list.length) return;
    var first = $(list[0]);
    var focusable = first.tagName === 'FIELDSET' ? first.querySelector('input') : first;
    focusable.focus({ preventScroll: true });
    first.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  // Помилка поля зникає, щойно людина почала її виправляти.
  ['input', 'change'].forEach(function (type) {
    form.addEventListener(type, function (e) {
      if (FIELD_ERRORS[e.target.name]) setFieldError(e.target.name, false);
      $('formError').textContent = '';
    });
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    var d = readForm();
    var errors = validate(d);
    $('formError').textContent = '';
    showFieldErrors(errors);
    if (errors.length) return;

    setBusy(submitBtn, true);
    api({
      action: 'lead', name: d.name, email: d.email, phone: d.phone, goal: d.goal,
      prediction: prediction, source: getSource(), consent: d.consent, hp: d.hp
    }).then(function (res) {
      setBusy(submitBtn, false);
      if (res && (res.status === 'new' || res.status === 'existing') && res.token && hasGift(res)) {
        memory.token = res.token;
        memory.name = d.name;
        save();
        showGift(res);
      } else if (res && res.status === 'closed') {
        showClosed();
      } else if (res && res.status === 'invalid' && res.fields && res.fields.length) {
        showFieldErrors(res.fields.filter(function (f) { return FIELD_ERRORS[f]; }));
      } else {
        throw new Error('lead: ' + (res && res.status));
      }
    }).then(null, function (err) {
      console.error(err);
      setBusy(submitBtn, false);
      $('formError').textContent = T.errorServer || '';
    });
  });

  /* ------------------------------------------------------- Урок і курси */

  function youtubeId(url) {
    var m = /(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/.exec(url);
    return m ? m[1] : '';
  }

  function safeUrl(url) { return /^https?:\/\//i.test(url || '') ? url : ''; }

  function showGift(data) {
    $('lessonTitle').textContent = memory.name
      ? fill(T.lessonTitle, { name: memory.name })
      : fill(T.lessonTitle, { name: '' }).replace(/,?\s+!/, '!');

    var id = youtubeId(data.lesson);
    var video = $('video');
    video.textContent = '';
    video.hidden = !id;
    if (id) {
      var frame = document.createElement('iframe');
      frame.title = T.videoLabel || '';
      frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      frame.referrerPolicy = 'strict-origin-when-cross-origin'; // без цього YouTube може не показати відео
      frame.allowFullscreen = true;
      frame.src = 'https://www.youtube.com/embed/' + id + '?rel=0&playsinline=1&hl=uk';
      video.appendChild(frame);
    }
    $('youtubeLink').href = safeUrl(data.lesson);

    courses = data.courses || [];
    asked = (data.interested || []).slice();
    showCourse(data.course);

    setView('gift', 'lessonTitle');
  }

  var courses = []; // усі курси з таблиці
  var asked = [];   // ID курсів, про які людина вже попросила розповісти

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = tidy(text);
    return node;
  }

  /** Знижка на цей курс, а решта курсів — у списку «Подивіться інші». */
  function showCourse(course) {
    $('courseTitle').textContent = tidy(fill(T.courseIntro, { course: course.title }));

    var main = $('courseMain');
    main.textContent = '';
    main.appendChild(courseCard(course));

    var others = $('courseOthers');
    others.textContent = '';
    courses.forEach(function (c) {
      if (c.id === course.id) return;
      var pick = el('button', 'other', '«' + c.title + '»');
      pick.type = 'button';
      pick.addEventListener('click', function () {
        showCourse(c);
        $('courseTitle').focus({ preventScroll: true });
        $('courseTitle').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      });
      others.appendChild(pick);
    });
    others.hidden = true;
    $('otherBtn').hidden = !others.childElementCount;
    $('otherBtn').setAttribute('aria-expanded', 'false');
  }

  $('otherBtn').addEventListener('click', function () {
    var others = $('courseOthers');
    others.hidden = !others.hidden;
    this.setAttribute('aria-expanded', String(!others.hidden));
  });

  function courseCard(course) {
    var card = el('div', 'course');
    card.appendChild(el('p', 'course-price', T.priceNote));

    var button = el('button', 'btn');
    button.type = 'button';
    var spinner = el('span', 'spinner');
    spinner.setAttribute('aria-hidden', 'true');
    button.appendChild(spinner);
    button.appendChild(el('span', '', T.detailsButton));
    var done = el('p', 'course-done');
    done.setAttribute('role', 'status');
    var error = el('p', 'form-error');
    error.setAttribute('role', 'alert');

    function markDone() {
      button.disabled = true;
      button.classList.add('is-done');
      done.textContent = tidy(T.detailsDone);
    }
    if (asked.indexOf(course.id) >= 0) markDone();

    button.addEventListener('click', function () {
      error.textContent = '';
      setBusy(button, true);
      api({ action: 'interest', token: memory.token, course: course.id }).then(function (res) {
        if (!res || res.status !== 'ok') {
          if (res && res.status === 'not_found') { memory.token = ''; save(); }
          throw new Error('interest: ' + (res && res.status));
        }
        setBusy(button, false);
        if (asked.indexOf(course.id) < 0) asked.push(course.id);
        markDone();
      }).then(null, function (err) {
        console.error(err);
        setBusy(button, false);
        error.textContent = T.errorServer || '';
      });
    });

    card.appendChild(button);
    card.appendChild(done);
    if (safeUrl(course.url)) {
      var site = el('a', 'btn btn-line', T.siteButton);
      site.href = course.url;
      site.target = '_blank';
      site.rel = 'noopener';
      card.appendChild(site);
    }
    card.appendChild(error);
    return card;
  }

  /* --------------------------------------------------------------- Сніг */

  function letItSnow() {
    for (var i = 0; i < 22; i++) {
      var flake = document.createElement('i');
      var time = rand(11, 24);
      flake.style.setProperty('--x', rand(0, 100) + '%');
      flake.style.setProperty('--y', rand(8, 90) + '%');
      flake.style.setProperty('--s', rand(3, 8) + 'px');
      flake.style.setProperty('--o', rand(0.45, 0.9).toFixed(2));
      flake.style.setProperty('--w', rand(-34, 34) + 'px');
      flake.style.setProperty('--t', time + 's');
      flake.style.setProperty('--d', -rand(0, time) + 's');
      $('snow').appendChild(flake);
    }
  }

  /* -------------------------------------------------------------- Старт */

  applyTexts();
  letItSnow();
  askServer().then(null, function () { /* немає звʼязку — горіхи працюють і так */ });
})();
