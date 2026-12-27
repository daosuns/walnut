/**
 * Сервер новорічної сторінки «Горішок» (HRme School).
 *
 * Скрипт привʼязаний до Google Таблиці з двома аркушами:
 *   «Заявки»       — хто лишив контакти й хто хоче деталі про курс;
 *   «Налаштування» — дата завершення, курси, уроки на вибір.
 *
 * Точка входу — doPost. Сторінка надсилає JSON з полем action:
 *   info     — чи сторінка ще відкрита (з токеном — ще й подарунки цієї людини);
 *   lead     — форма (name, email, phone, goal, prediction, source, consent, hp);
 *   interest — натискання «Розкажіть мені про курс» (token, course);
 *   choose   — вибір уроку (token, lesson — назва уроку). Вибір остаточний.
 *
 * Для запуску вручну (обрати у списку зверху → Run):
 *   setup() — створює аркуші, заголовки та заповнює «Налаштування».
 */

var TZ = 'Europe/Kyiv';
var SHEET_LEADS = 'Заявки';
var SHEET_SETTINGS = 'Налаштування';
var YES = 'так';
var NO = 'ні';
var UNKNOWN_SOURCE = 'невідомо';
var DATE_FORMAT = 'dd.MM.yyyy HH:mm:ss';
var HEADER_COLOR = '#ffe88a';

var LEAD_HEADERS = [
  '№', 'Дата і час', 'Імʼя', 'Email', 'Телефон', 'Телефон (нормалізований)',
  'Що хоче прокачати', 'Запропонований курс', 'Передбачення', 'Звідки',
  'Хоче деталі', 'Час натискання', 'Знижка на курс', 'Токен', 'Вибраний урок'
];
// Номери колонок (з нуля) на аркуші «Заявки».
var COL = {
  NUM: 0, DATE: 1, NAME: 2, EMAIL: 3, PHONE: 4, PHONE_NORM: 5,
  GOAL: 6, COURSE: 7, PREDICTION: 8, SOURCE: 9,
  WANTS: 10, WANTS_AT: 11, WANTS_COURSE: 12, TOKEN: 13, LESSON: 14
};
// Формати комірок нового рядка: '@' — простий текст, щоб «+380…» не перетворився на число.
var ROW_FORMATS = ['0', DATE_FORMAT, '@', '@', '@', '@', '@', '@', '@', '@', '@', DATE_FORMAT, '@', '@', '@'];

// Відповідь у формі. Її ID збігається з ID курсу на аркуші «Налаштування».
var GOALS = {
  recruiting: 'Навички рекрутингу',
  hr: 'HR-навички',
  agency: 'Відкрити власну рекрутингову агенцію'
};

var COURSE_HEADERS = ['ID', 'Для відповіді', 'Назва курсу', 'Сайт курсу'];
var DEFAULT_COURSES = [
  ['recruiting', GOALS.recruiting, 'Рекрутинг в умовах кадрового голоду', 'https://hrme.site/'],
  ['hr', GOALS.hr, 'HR без бюджету', 'https://hrme.site/hrb'],
  ['agency', GOALS.agency, 'Своя рекрутингова агенція', 'https://hrme.site/agency']
];

// Параметри стоять у колонках G–I, окремо від таблиці курсів.
var PARAMS_FIRST_COL = 7; // G
var PARAM_HEADERS = ['Параметр', 'Значення', 'Пояснення'];

// Уроки на вибір — у колонках K–M. Порядок рядків = порядок кнопок на сторінці.
var LESSONS_FIRST_COL = 11; // K
var LESSON_HEADERS = ['Назва уроку', 'Тривалість', 'Посилання на урок'];
var DEFAULT_LESSONS = [
  ['Помилки в опитуваннях', '11 хв', 'https://youtu.be/bAF6vCbPd6g'],
  ['Як створити культуру навчання', '20 хв', 'https://youtu.be/e9yzMc4lawA'],
  ['Чи вам по дорозі з власником бізнесу', '9 хв', 'https://youtu.be/V9W2a_qpfiI'],
  ['Приведи друга: як отримати більше кандидатів', '9 хв', 'https://youtu.be/ptojvQC9m_4'],
  ['Переговори з наймаючими менеджерами', '8 хв', 'https://youtu.be/x2rGahAROaw']
];

var EMAIL_RE = /^[\p{L}\p{N}_][^\s@]*@[^\s@]+\.[^\s@.]{2,}$/u;
var TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var LOCK_WAIT_MS = 15000; // менше, ніж чекає сторінка (20 с)


/* ============================== Вебзастосунок ============================== */

function doPost(e) {
  var result;
  try {
    var data = parseBody_(e);
    if (data && data.action === 'info') result = info_(data);
    else if (data && data.action === 'lead') result = lead_(data);
    else if (data && data.action === 'interest') result = interest_(data);
    else if (data && data.action === 'choose') result = choose_(data);
    else result = { status: 'invalid' };
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    result = { status: 'error' };
  }
  return json_(result);
}

/** Відкрийте адресу вебзастосунку в браузері: якщо бачите {"status":"ok"} — скрипт працює. */
function doGet() {
  return json_({ status: 'ok', service: 'walnut' });
}

function parseBody_(e) {
  if (!e || !e.postData || !e.postData.contents) return null;
  try {
    var data = JSON.parse(e.postData.contents);
    return data && typeof data === 'object' ? data : null;
  } catch (err) {
    return null;
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


/* ================================== info ================================== */

function info_(d) {
  var ss = SpreadsheetApp.getActive();
  var settings = readSettings_(ss);
  if (isClosed_(settings)) return { status: 'closed' };

  var result = { status: 'open' };
  var token = String(d.token || '').trim();
  if (token) {
    // Людина вже лишала контакти в цьому браузері: віддаємо подарунки без форми.
    var sheet = getLeadsSheet_(ss);
    var found = TOKEN_RE.test(token) ? findByToken_(readLeads_(sheet), token) : null;
    result.lead = found
      ? gift_(settings, courseOfRow_(found.values, settings), found.values, chosenLesson_(sheet, found, settings))
      : null;
  }
  return result;
}


/* ================================== lead ================================== */

function lead_(d) {
  var ss = SpreadsheetApp.getActive();
  var settings = readSettings_(ss);
  if (isClosed_(settings)) return { status: 'closed' };

  var form = validateForm_(d);
  if (form.errors.length) return { status: 'invalid', fields: form.errors };

  var course = settings.byId[form.goal];
  if (!course) throw new Error('На аркуші «' + SHEET_SETTINGS + '» немає курсу з ID ' + form.goal);

  // Пастка для ботів: відповідаємо як зазвичай, але нічого не записуємо.
  if (String(d.hp || '').trim() !== '') {
    return withStatus_('new', Utilities.getUuid(), gift_(settings, course, null, null));
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return { status: 'error' };
  try {
    var sheet = getLeadsSheet_(ss);
    var rows = readLeads_(sheet);

    var existing = findExisting_(rows, form.email, form.phoneNorm);
    if (existing) {
      // Той самий email або телефон: оновлюємо лише відповідь і курс.
      sheet.getRange(existing.row, COL.GOAL + 1, 1, 2)
        .setNumberFormats([['@', '@']])
        .setValues([[GOALS[form.goal], course.title]]);
      SpreadsheetApp.flush();
      return withStatus_('existing', String(existing.values[COL.TOKEN]),
        gift_(settings, course, existing.values, chosenLesson_(sheet, existing, settings)));
    }

    var token = Utilities.getUuid();
    var row = [];
    row[COL.NUM] = nextNumber_(rows);
    row[COL.DATE] = new Date();
    row[COL.NAME] = form.name;
    row[COL.EMAIL] = form.email;
    row[COL.PHONE] = form.phone;
    row[COL.PHONE_NORM] = form.phoneNorm;
    row[COL.GOAL] = GOALS[form.goal];
    row[COL.COURSE] = course.title;
    row[COL.PREDICTION] = cleanText_(d.prediction, 300);
    row[COL.SOURCE] = cleanSource_(d.source);
    row[COL.WANTS] = NO;
    row[COL.WANTS_AT] = '';
    row[COL.WANTS_COURSE] = '';
    row[COL.TOKEN] = token;
    row[COL.LESSON] = '';

    sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length)
      .setNumberFormats([ROW_FORMATS])
      .setValues([row]);
    SpreadsheetApp.flush();

    return withStatus_('new', token, gift_(settings, course, row, null));
  } finally {
    lock.releaseLock();
  }
}

/**
 * Курс під запит, усі курси та ті, про які людина вже попросила розповісти.
 * Уроки: lesson — уже вибраний (з посиланням) або null; lessons — що можна вибрати (без посилань).
 */
function gift_(settings, course, values, lesson) {
  var wanted = values ? String(values[COL.WANTS_COURSE] || '').split(', ') : [];
  return {
    lesson: lesson,
    lessons: settings.lessons.map(function (l) { return { title: l.title, duration: l.duration }; }),
    course: course,
    courses: settings.courses,
    interested: settings.courses.filter(function (c) { return wanted.indexOf(c.title) >= 0; })
      .map(function (c) { return c.id; })
  };
}

function withStatus_(status, token, gift) {
  gift.status = status;
  gift.token = token;
  return gift;
}

/** Перевіряє поля форми. Повертає очищені значення та список полів з помилками. */
function validateForm_(d) {
  var errors = [];

  var name = cleanText_(d.name, 60);
  if (!/\p{L}/u.test(name)) errors.push('name');

  var email = String(d.email || '').replace(/\s+/g, '').toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) errors.push('email');

  var phone = String(d.phone || '').trim();
  var phoneNorm = normalizePhone_(phone);
  if (!phoneNorm) errors.push('phone');

  var goal = String(d.goal || '').trim();
  if (!GOALS.hasOwnProperty(goal)) errors.push('goal');

  if (d.consent !== true) errors.push('consent');

  return { errors: errors, name: name, email: email, phone: phone, phoneNorm: phoneNorm, goal: goal };
}

/**
 * Лише цифри; 0XXXXXXXXX → 380XXXXXXXXX (і 80XXXXXXXXX → 380XXXXXXXXX).
 * Іноземні номери приймаються як є. Від 10 до 15 цифр, інакше порожній рядок.
 */
function normalizePhone_(raw) {
  if (!raw || raw.length > 30) return '';
  if (!/^\+?[\d\s().\-]+$/.test(raw)) return '';
  var digits = raw.replace(/\D/g, '');
  if (/^0\d{9}$/.test(digits)) digits = '38' + digits;
  else if (/^80\d{9}$/.test(digits)) digits = '3' + digits;
  if (digits.length < 10 || digits.length > 15) return '';
  return digits;
}

/** Текст від людини: один рядок, без символів на початку, які таблиця сприйняла б як формулу. */
function cleanText_(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ').replace(/^[\s=+\-@']+/, '').trim().slice(0, max);
}

function cleanSource_(value) {
  var s = String(value || '').trim().toLowerCase().replace(/[^a-z0-9_\-]/g, '').replace(/^-+/, '').slice(0, 40);
  return s || UNKNOWN_SOURCE;
}


/* ================================ interest ================================ */

function interest_(d) {
  var token = String(d.token || '').trim();
  if (!TOKEN_RE.test(token)) return { status: 'not_found' };

  var ss = SpreadsheetApp.getActive();
  var settings = readSettings_(ss);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return { status: 'error' };
  try {
    var sheet = getLeadsSheet_(ss);
    var found = findByToken_(readLeads_(sheet), token);
    if (!found) return { status: 'not_found' };

    // Попросити можна й про інший курс зі списку, тому записуємо, про який саме.
    var course = settings.byId[String(d.course || '').trim()] || courseOfRow_(found.values, settings);
    var wanted = String(found.values[COL.WANTS_COURSE] || '').split(', ').filter(String);
    if (!isYes_(found.values[COL.WANTS]) || wanted.indexOf(course.title) < 0) {
      if (wanted.indexOf(course.title) < 0) wanted.push(course.title);
      sheet.getRange(found.row, COL.WANTS + 1, 1, 3)
        .setNumberFormats([['@', DATE_FORMAT, '@']])
        .setValues([[YES, new Date(), wanted.join(', ')]]);
      SpreadsheetApp.flush();
    }
    return { status: 'ok' };
  } finally {
    lock.releaseLock();
  }
}


/* ================================= choose ================================= */

/** Записує вибраний урок. Якщо людина вже вибирала, повертає той самий урок і нічого не змінює. */
function choose_(d) {
  var token = String(d.token || '').trim();
  if (!TOKEN_RE.test(token)) return { status: 'not_found' };

  var ss = SpreadsheetApp.getActive();
  var settings = readSettings_(ss);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) return { status: 'error' };
  try {
    var sheet = getLeadsSheet_(ss);
    var found = findByToken_(readLeads_(sheet), token);
    if (!found) return { status: 'not_found' };

    var lesson = chosenLesson_(sheet, found, settings);
    if (!lesson) {
      lesson = findLesson_(settings, 'title', String(d.lesson || '').trim());
      if (!lesson) return { status: 'invalid' };
      // Назва з посиланням усередині: вибір збережеться, навіть якщо урок потім перейменують.
      sheet.getRange(found.row, COL.LESSON + 1)
        .setNumberFormat('@')
        .setRichTextValue(SpreadsheetApp.newRichTextValue().setText(lesson.title).setLinkUrl(lesson.url).build());
      SpreadsheetApp.flush();
    }
    return { status: 'ok', lesson: lesson };
  } finally {
    lock.releaseLock();
  }
}

function findLesson_(settings, key, value) {
  return settings.lessons.filter(function (l) { return l[key] === value; })[0] || null;
}

/** Урок, який людина вже вибрала, або null. */
function chosenLesson_(sheet, found, settings) {
  var title = String(found.values[COL.LESSON] || '').trim();
  if (!title) return null;
  var lesson = findLesson_(settings, 'title', title);
  if (lesson) return lesson;
  // Урок перейменували або прибрали з «Налаштувань»: шукаємо за посиланням із комірки.
  var rich = sheet.getRange(found.row, COL.LESSON + 1).getRichTextValue();
  var url = rich ? String(rich.getLinkUrl() || '') : '';
  return url ? findLesson_(settings, 'url', url) || { title: title, duration: '', url: url } : null;
}


/* ============================ Робота з таблицею ============================ */

function getLeadsSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_LEADS);
  if (!sheet) throw new Error('Немає аркуша «' + SHEET_LEADS + '». Запустіть setup().');
  return sheet;
}

/** Рядки заявок без заголовка і без порожніх рядків. */
function readLeads_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, LEAD_HEADERS.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (String(v[COL.EMAIL]).trim() === '' && String(v[COL.TOKEN]).trim() === '') continue;
    rows.push({ row: i + 2, values: v });
  }
  return rows;
}

function findExisting_(rows, email, phoneNorm) {
  for (var i = 0; i < rows.length; i++) {
    var v = rows[i].values;
    if (String(v[COL.EMAIL]).trim().toLowerCase() === email ||
        String(v[COL.PHONE_NORM]).trim() === phoneNorm) {
      return rows[i];
    }
  }
  return null;
}

function findByToken_(rows, token) {
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].values[COL.TOKEN]).trim() === token) return rows[i];
  }
  return null;
}

/** Найбільший номер + 1, щоб після видалення рядка номери не повторювалися. */
function nextNumber_(rows) {
  return rows.reduce(function (max, r) {
    return Math.max(max, Number(r.values[COL.NUM]) || 0);
  }, 0) + 1;
}

/** Курс під відповідь із рядка заявки. */
function courseOfRow_(v, settings) {
  var goal = String(v[COL.GOAL]).trim();
  for (var id in GOALS) {
    if (GOALS[id] === goal && settings.byId[id]) return settings.byId[id];
  }
  return settings.courses[0];
}

function readSettings_(ss) {
  var sheet = ss.getSheetByName(SHEET_SETTINGS);
  if (!sheet) throw new Error('Немає аркуша «' + SHEET_SETTINGS + '». Запустіть setup().');
  var last = Math.max(sheet.getLastRow(), 2);

  var courses = [];
  var byId = {};
  sheet.getRange(2, 1, last - 1, COURSE_HEADERS.length).getValues().forEach(function (r) {
    var id = String(r[0]).trim();
    if (!id) return;
    var c = { id: id, title: String(r[2]).trim(), url: String(r[3]).trim() };
    courses.push(c);
    byId[id] = c;
  });

  var params = {};
  sheet.getRange(2, PARAMS_FIRST_COL, last - 1, 2).getValues().forEach(function (r) {
    var key = String(r[0]).trim();
    if (key) params[key] = r[1];
  });

  // Назви й тривалість беремо так, як їх видно в комірці.
  var lessons = sheet.getRange(2, LESSONS_FIRST_COL, last - 1, LESSON_HEADERS.length).getDisplayValues()
    .map(function (r) {
      return { title: String(r[0]).trim(), duration: String(r[1]).trim(), url: String(r[2]).trim() };
    })
    .filter(function (l) { return l.title && l.url; });

  return {
    courses: courses,
    byId: byId,
    lessons: lessons,
    endDate: toDate_(params.end_date)
  };
}

function isClosed_(settings) {
  return !!settings.endDate && new Date().getTime() > settings.endDate.getTime();
}

function isYes_(v) {
  return v === true || String(v).trim().toLowerCase() === YES;
}

/** Дата з комірки: справжня дата або текст у форматі 10.01.2027 23:59. */
function toDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) return v;
  var s = String(v || '').trim();
  if (!s) return null;
  var formats = ['dd.MM.yyyy HH:mm:ss', 'dd.MM.yyyy HH:mm', 'dd.MM.yyyy'];
  for (var i = 0; i < formats.length; i++) {
    try {
      var d = Utilities.parseDate(s, TZ, formats[i]);
      if (d && !isNaN(d.getTime())) return d;
    } catch (err) { /* пробуємо наступний формат */ }
  }
  console.warn('Не вдалося прочитати end_date: ' + s + '. Сторінка не закриється автоматично.');
  return null;
}


/* ================================== setup ================================= */

/**
 * Створює обидва аркуші та заголовки, заповнює «Налаштування».
 * Безпечно запускати повторно: наявні дані не перезаписуються.
 */
function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);

  // Аркуш «Заявки»
  var p = ss.getSheetByName(SHEET_LEADS) || ss.insertSheet(SHEET_LEADS, 0);
  p.getRange(1, 1, 1, LEAD_HEADERS.length).setValues([LEAD_HEADERS])
    .setFontWeight('bold').setBackground(HEADER_COLOR).setWrap(true).setVerticalAlignment('middle');
  p.setFrozenRows(1);
  [50, 150, 140, 220, 150, 150, 190, 270, 380, 100, 80, 150, 270, 290, 330]
    .forEach(function (w, i) { p.setColumnWidth(i + 1, w); });

  // Аркуш «Налаштування»
  var s = ss.getSheetByName(SHEET_SETTINGS) || ss.insertSheet(SHEET_SETTINGS, 1);
  s.getRange(1, 1, 1, COURSE_HEADERS.length).setValues([COURSE_HEADERS]);
  if (String(s.getRange(2, 1).getValue()).trim() === '') {
    s.getRange(2, 1, DEFAULT_COURSES.length, COURSE_HEADERS.length).setValues(DEFAULT_COURSES);
  }

  s.getRange(1, PARAMS_FIRST_COL, 1, PARAM_HEADERS.length).setValues([PARAM_HEADERS]);
  if (String(s.getRange(2, PARAMS_FIRST_COL).getValue()).trim() === '') {
    var endDate = Utilities.parseDate('10.01.2027 23:59', TZ, 'dd.MM.yyyy HH:mm');
    s.getRange(2, PARAMS_FIRST_COL, 1, PARAM_HEADERS.length).setValues([
      ['end_date', endDate, 'Після цієї дати й часу (Київ) сторінка показує «Горішки закінчились». Час вказуйте обовʼязково']
    ]);
  }
  s.getRange(2, PARAMS_FIRST_COL + 1).setNumberFormat('dd.MM.yyyy HH:mm');

  s.getRange(1, LESSONS_FIRST_COL, 1, LESSON_HEADERS.length).setValues([LESSON_HEADERS]);
  if (String(s.getRange(2, LESSONS_FIRST_COL).getValue()).trim() === '') {
    s.getRange(2, LESSONS_FIRST_COL, DEFAULT_LESSONS.length, LESSON_HEADERS.length)
      .setNumberFormat('@').setValues(DEFAULT_LESSONS);
  }

  [s.getRange(1, 1, 1, COURSE_HEADERS.length), s.getRange(1, PARAMS_FIRST_COL, 1, PARAM_HEADERS.length),
    s.getRange(1, LESSONS_FIRST_COL, 1, LESSON_HEADERS.length)]
    .forEach(function (r) { r.setFontWeight('bold').setBackground(HEADER_COLOR); });
  s.setFrozenRows(1);
  [100, 190, 300, 220, 30, 30, 110, 260, 560, 30, 330, 100, 250].forEach(function (w, i) { s.setColumnWidth(i + 1, w); });

  // Прибираємо порожній аркуш, який Google створює за замовчуванням.
  ss.getSheets().forEach(function (sh) {
    var name = sh.getName();
    if (name !== SHEET_LEADS && name !== SHEET_SETTINGS &&
        sh.getLastRow() === 0 && ss.getSheets().length > 2) {
      ss.deleteSheet(sh);
    }
  });

  console.log('Готово: аркуші «' + SHEET_LEADS + '» і «' + SHEET_SETTINGS + '» на місці.');
  if (Session.getScriptTimeZone() !== TZ) {
    console.warn('Часовий пояс скрипта — ' + Session.getScriptTimeZone() +
      '. Змініть його на ' + TZ + ': Project Settings → Time zone.');
  }
}
