const DASHBOARD_READS_ = [
  {key: 'actions', property: 'DOT_ACTIONS_RANGE', columns: ['title', 'dueAt', 'reason']},
  {key: 'watches', property: 'DOT_WATCHES_RANGE', columns: ['title', 'checkedAt', 'nextAt', 'reason']},
  {key: 'schedules', property: 'DOT_SCHEDULES_RANGE', columns: ['title', 'state', 'lastRunAt', 'nextAt']}
];
const DASHBOARD_STATES_ = ['ok', 'unchanged', 'not_run', 'unverified', 'failed'];

function sheetConfig_(properties) {
  const sheetId = (properties.getProperty('DOT_SHEET_ID') || '').trim();
  const ranges = DASHBOARD_READS_.map(spec =>
    (properties.getProperty(spec.property) || '').trim());
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(sheetId) ||
      !ranges.every((range, index) => validRange_(range, DASHBOARD_READS_[index].columns.length))) return null;
  return {sheetId, ranges};
}

function readDashboard_(config) {
  const {sheetId, ranges} = config;

  const result = Sheets.Spreadsheets.Values.batchGet(sheetId, {
    ranges,
    majorDimension: 'ROWS',
    valueRenderOption: 'FORMATTED_VALUE'
  });
  if (!Array.isArray(result.valueRanges) || result.valueRanges.length !== ranges.length) {
    throw new Error('Unexpected sheet response');
  }

  const data = {};
  DASHBOARD_READS_.forEach((spec, index) => {
    data[spec.key] = parseRows_(result.valueRanges[index].values || [], spec.columns);
  });
  const dueTime = row => row.dueAt ? Date.parse(row.dueAt) : Infinity;
  data.actions.sort((a, b) => dueTime(a) - dueTime(b));
  return data;
}

function validRange_(range, width) {
  const parts = /^'(?:[^']|'')+'!([A-Z]{1,3})([1-9]\d{0,6}):([A-Z]{1,3})([1-9]\d{0,6})$/.exec(range);
  if (!parts) return false;
  const [, fromCol, top, toCol, bottom] = parts;
  const position = col => [...col].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
  const height = Number(bottom) - Number(top) + 1;
  return position(toCol) - position(fromCol) + 1 === width && height >= 2 && height <= 201;
}

function parseRows_(values, columns) {
  const [header = [], ...rows] = values;
  if (header.length !== columns.length || !columns.every((key, index) => key === header[index])) {
    throw new Error('Unexpected header');
  }
  return rows.filter(row => row.some(value => String(value).trim() !== '')).map(row => {
    const entry = {};
    columns.forEach((key, index) => {
      const value = String(row[index] ?? '').trim();
      if ((key === 'title' && (!value || value.length > 120)) ||
          (key === 'reason' && value.length > 400) ||
          (key.endsWith('At') && value && !validDate_(value)) ||
          (key === 'state' && !DASHBOARD_STATES_.includes(value))) {
        throw new Error('Invalid dashboard field');
      }
      entry[key] = value;
    });
    return entry;
  });
}

function validDate_(value) {
  const parts = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day] = parts;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCMonth() === Number(month) - 1;
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Dot ダッシュボード')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getDashboard() {
  try {
    const properties = PropertiesService.getScriptProperties();
    const owner = (properties.getProperty('DOT_OWNER_EMAIL') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(owner)) {
      return {ok: false, code: 'UNCONFIGURED'};
    }
    const active = (Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    const effective = (Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
    if (active !== owner || effective !== owner) {
      return {ok: false, code: 'AUTH_REQUIRED'};
    }

    const config = sheetConfig_(properties);
    if (!config) return {ok: false, code: 'UNCONFIGURED'};
    return {ok: true, data: readDashboard_(config)};
  } catch (_) {
    return {ok: false, code: 'READ_FAILED'};
  }
}
