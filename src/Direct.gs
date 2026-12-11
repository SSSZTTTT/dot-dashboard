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
