// Only explicit refreshes of the same authenticated document can reuse prior data.
// Never persist this cache or use it to verify a write.
function createDashboardSnapshot({validSession, dateFormatter}) {
  let snapshot;

  function clear() {
    snapshot = undefined;
  }

  function savedPins(token, value) {
    if (snapshot && snapshot.token === token) snapshot.pins = {value,at:new Date().toISOString()};
  }

  function savedPersonal(token, personal) {
    if (snapshot && snapshot.token === token) snapshot.manual = {personal,at:new Date().toISOString()};
  }

  function display(input, token) {
    if (!Number.isFinite(Date.parse(input?.fetchedAt))) throw new Error('Expected snapshot');
    if (!validSession(token) || snapshot?.token !== token) snapshot = {token};
    const data = {...input};
    const previous = at=>'前回取得分（'+dateFormatter.format(new Date(at))+' JST）';
    const regularFailed = !Array.isArray(input.tasks) || !Number.isFinite(Date.parse(input.reflectedAt));
    if (regularFailed) {
      Object.assign(data,snapshot.regular || {tasks:[],completed:[],memos:[],reflectedAt:null});
      data.regularWarning = '実行タスクを取得できません。' + (snapshot.regular ? previous(snapshot.regular.at) : '更新してください。');
    } else if (input.regularSkipped) {
      data.regularWarning = '実行タスク '+input.regularSkipped+' 件を読み飛ばしました。入力を確認して更新してください。';
    } else {
      const {tasks,completed,memos,reflectedAt,progressComplete,fetchedAt:at} = input;
      snapshot.regular = {tasks,completed,memos,reflectedAt,progressComplete,at};
    }
    if (input.personal === null) {
      data.personal = snapshot.manual?.personal || null;
      data.manualWarning = '手動タスクを取得できません。' + (snapshot.manual ? previous(snapshot.manual.at) : '更新して再確認してください。');
      data.manualStale = true;
    } else if (input.personalSkipped) {
      data.manualWarning = '手動タスク '+input.personalSkipped+' 件を読み飛ばしました。入力を確認して更新してください。';
    } else if (Array.isArray(input.personal)) {
      snapshot.manual = {personal:input.personal,at:input.personalFetchedAt || input.fetchedAt};
    }
    if (input.pins === null && snapshot.pins) {
      data.pins = snapshot.pins.value;
      data.pinWarning = 'ピンは'+previous(snapshot.pins.at)+'です。更新してください。';
    } else if (input.pins && Array.isArray(input.pins.keys)) {
      snapshot.pins = {value:input.pins,at:input.fetchedAt};
    }
    data.incomplete = !!(data.manualWarning || data.regularWarning);
    return data;
  }

  return {clear, display, savedPins, savedPersonal};
}
