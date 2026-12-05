import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = 'https://kylrwmtgrxyfqeopypal.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_eBf4ca0Bc-98n7DcN2lbdQ_FTsXWR52';
const MEDIA_BUCKET = 'chat-media';
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

const $ = (id) => document.getElementById(id);
const toastEl = $('toast');
const messageList = $('messages');
const matchButton = $('matchBtn');
const messageInput = $('messageInput');
let toastTimer;
let user = null;
let profile = null;
let pendingAvatarFile = null;
let activeRoomId = null;
let partner = null;
let matchTimer = null;
let messageChannel = null;
let partnerPresenceSeen = false;
let partnerLeft = false;
let partnerLeaveTimer = null;
let matchAudioContext = null;
let recorder = null;
let recordingChunks = [];
const renderedMessageIds = new Set();

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function setChatStatus(text, online = false) {
  const status = $('chatStatus');
  if (status) status.innerHTML = `<i class="${online ? 'online-dot' : ''}"></i>${text}`;
}

function setChatHeader(name, bio = '', avatarUrl = null) {
  $('peerName').textContent = name;
  $('peerBio').textContent = bio || '對方還沒有填寫自我介紹。';
  $('peerBio').title = bio || '';
  $('peerAvatar').replaceChildren();
  if (avatarUrl) {
    const image = document.createElement('img');
    image.src = avatarUrl;
    image.alt = `${name} 的頭貼`;
    $('peerAvatar').append(image);
  } else {
    $('peerAvatar').textContent = name.slice(0, 1) || '？';
  }
}

function setNickname(name) {
  $('nicknameInput').value = name || '';
}

function updateAvatarControls() {
  $('removeAvatarBtn').disabled = !(pendingAvatarFile || profile?.avatar_path);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function selectedLookingFor() {
  const value = document.querySelector('[data-group="gender"].active')?.dataset.value || 'any';
  return value === 'all' ? 'any' : value;
}

function updatePreference(value) {
  document.querySelectorAll('[data-group="gender"]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.value === value);
  });
}

function renderEmptyState(text) {
  messageList.replaceChildren();
  const placeholder = document.createElement('div');
  placeholder.className = 'empty-chat';
  placeholder.textContent = text;
  messageList.append(placeholder);
}

function messageTime(dateValue) {
  return new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(dateValue));
}

async function signedMediaUrl(path) {
  if (!path) return null;
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

async function renderMessage(message) {
  if (!message || renderedMessageIds.has(message.id)) return;
  renderedMessageIds.add(message.id);
  const mine = message.sender_id === user.id;
  const row = document.createElement('div');
  row.className = `bubble-row${mine ? ' me' : ''}`;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = messageTime(message.created_at);

  if (message.message_type === 'text') {
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = message.body || '';
    row.append(bubble);
  } else {
    try {
      const url = await signedMediaUrl(message.media_path);
      if (message.message_type === 'image') {
        const image = document.createElement('img');
        image.className = 'photo';
        image.src = url;
        image.alt = '聊天室照片';
        row.append(image);
      } else if (message.message_type === 'audio') {
        const audio = document.createElement('audio');
        audio.className = 'audio-player';
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = url;
        row.append(audio);
      }
    } catch (error) {
      const bubble = document.createElement('div');
      bubble.className = 'bubble media-error';
      bubble.textContent = '媒體暫時無法載入';
      row.append(bubble);
      console.error('讀取聊天室媒體失敗', error);
    }
  }

  row.append(time);
  messageList.querySelector('.empty-chat')?.remove();
  messageList.append(row);
  messageList.scrollTop = messageList.scrollHeight;
}

async function loadMessages() {
  if (!activeRoomId) return;
  const { data, error } = await supabase
    .from('messages')
    .select('id, room_id, sender_id, message_type, body, media_path, created_at')
    .eq('room_id', activeRoomId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  messageList.replaceChildren();
  renderedMessageIds.clear();
  if (!data.length) renderEmptyState('配對成功，傳送第一則訊息吧。');
  for (const message of data) await renderMessage(message);
}

async function subscribeToRoom() {
  if (messageChannel) await supabase.removeChannel(messageChannel);
  partnerPresenceSeen = false;
  const roomId = activeRoomId;
  messageChannel = supabase
    .channel(`room-${roomId}`, { config: { presence: { key: user.id } } })
    .on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}`
    }, ({ new: message }) => { void renderMessage(message); })
    .on('presence', { event: 'sync' }, () => {
      const presence = messageChannel?.presenceState() || {};
      if (Object.entries(presence).some(([key, entries]) => key !== user.id && entries.length)) partnerPresenceSeen = true;
    })
    .on('presence', { event: 'join' }, ({ key }) => {
      if (key !== user.id) partnerPresenceSeen = true;
    })
    .on('presence', { event: 'leave' }, ({ key }) => {
      if (key !== user.id) handlePartnerLeft();
    })
    .subscribe(async (status) => {
      if (status !== 'SUBSCRIBED') return;
      setChatStatus('即時聊天已連線', true);
      const { error } = await messageChannel.track({ user_id: user.id });
      if (error) console.error('聊天室狀態同步失敗', error);
      clearTimeout(partnerLeaveTimer);
      partnerLeaveTimer = setTimeout(() => {
        const presence = messageChannel?.presenceState() || {};
        const hasPartner = Object.entries(presence).some(([key, entries]) => key !== user.id && entries.length);
        if (activeRoomId === roomId && !hasPartner) handlePartnerLeft();
      }, 20000);
    });
}

function handlePartnerLeft() {
  if (!activeRoomId || partnerLeft) return;
  partnerLeft = true;
  clearTimeout(partnerLeaveTimer);
  if (recorder?.state === 'recording') recorder.stop();
  $('voiceBtn').textContent = '♫';
  $('voiceBtn').classList.remove('recording');
  setChatStatus('對方已離開聊天室');
  $('partnerLeftNotice').hidden = false;
  ['messageInput', 'sendBtn', 'photoBtn', 'voiceBtn'].forEach((id) => { $(id).disabled = true; });
  toast('對方已離開，可以繼續配對下一位。');
}

async function startNextMatch() {
  if (!activeRoomId || !partnerLeft) return;
  const nextButton = $('nextMatchBtn');
  nextButton.disabled = true;
  nextButton.textContent = '正在準備下一位…';
  try {
    const { error } = await supabase.rpc('leave_chat_room', { p_room_id: activeRoomId });
    if (error) throw error;
    clearTimeout(partnerLeaveTimer);
    if (messageChannel) await supabase.removeChannel(messageChannel);
    messageChannel = null;
    activeRoomId = null;
    partner = null;
    partnerLeft = false;
    partnerPresenceSeen = false;
    renderedMessageIds.clear();
    $('partnerLeftNotice').hidden = true;
    ['messageInput', 'sendBtn', 'photoBtn', 'voiceBtn'].forEach((id) => { $(id).disabled = false; });
    setChatHeader('尚未配對');
    setChatStatus('正在尋找下一位');
    renderEmptyState('正在尋找下一位聊天對象…');
    showSetupScreen();
    await startMatching();
  } catch (error) {
    console.error('下一位配對失敗', error);
    nextButton.disabled = false;
    nextButton.textContent = '繼續配對下一位';
    toast(error.message || '無法開始下一次配對，請再試一次。');
  }
}

async function leaveCurrentChat() {
  if (!activeRoomId) return;
  if (!window.confirm('確定要離開目前的聊天室嗎？')) return;
  const leaveButton = $('leaveChatBtn');
  const roomId = activeRoomId;
  leaveButton.disabled = true;
  leaveButton.textContent = '離開中…';
  try {
    const { error } = await supabase.rpc('leave_chat_room', { p_room_id: roomId });
    if (error) throw error;
    clearTimeout(partnerLeaveTimer);
    if (recorder?.state === 'recording') recorder.stop();
    $('voiceBtn').textContent = '♫';
    $('voiceBtn').classList.remove('recording');
    if (messageChannel) {
      try { await supabase.removeChannel(messageChannel); }
      catch (error) { console.warn('離開聊天室後清理即時連線失敗', error); }
    }
    messageChannel = null;
    activeRoomId = null;
    partner = null;
    partnerLeft = false;
    partnerPresenceSeen = false;
    $('partnerLeftNotice').hidden = true;
    setChatHeader('尚未配對');
    setChatStatus('尚未配對');
    renderEmptyState('選擇配對對象後，按下開始匿名配對。');
    showSetupScreen();
    toast('已離開聊天室');
  } catch (error) {
    console.error('離開聊天室失敗', error);
    toast(error.message || '離開失敗，請再試一次。');
  } finally {
    leaveButton.disabled = false;
    leaveButton.textContent = '離開聊天室';
  }
}

async function blockCurrentPartner() {
  if (!activeRoomId || !partner) return;
  if (!window.confirm('封鎖後，30 分鐘內不會再配對到這位使用者。確定封鎖並離開聊天室嗎？')) return;
  const blockButton = $('blockPartnerBtn');
  const roomId = activeRoomId;
  blockButton.disabled = true;
  blockButton.textContent = '封鎖中…';
  try {
    const { error } = await supabase.rpc('block_chat_partner', { p_room_id: roomId });
    if (error) throw error;
    clearTimeout(partnerLeaveTimer);
    if (recorder?.state === 'recording') recorder.stop();
    $('voiceBtn').textContent = '♫';
    $('voiceBtn').classList.remove('recording');
    if (messageChannel) {
      try { await supabase.removeChannel(messageChannel); }
      catch (error) { console.warn('封鎖後清理即時連線失敗', error); }
    }
    messageChannel = null;
    activeRoomId = null;
    partner = null;
    partnerLeft = false;
    partnerPresenceSeen = false;
    $('partnerLeftNotice').hidden = true;
    setChatHeader('尚未配對');
    setChatStatus('尚未配對');
    renderEmptyState('選擇配對對象後，按下開始匿名配對。');
    showSetupScreen();
    toast('已封鎖此使用者，30 分鐘內不會再配對到。');
  } catch (error) {
    console.error('封鎖使用者失敗', error);
    toast(error.message || '封鎖失敗，請再試一次。');
  } finally {
    blockButton.disabled = false;
    blockButton.textContent = '封鎖';
  }
}

function unlockMatchSound() {
  if (!('AudioContext' in window || 'webkitAudioContext' in window)) return;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!matchAudioContext) matchAudioContext = new AudioContextClass();
  if (matchAudioContext.state === 'suspended') void matchAudioContext.resume();
}

function playMatchSound() {
  if (!matchAudioContext || matchAudioContext.state !== 'running') return;
  const now = matchAudioContext.currentTime;
  [659.25, 880].forEach((frequency, index) => {
    const oscillator = matchAudioContext.createOscillator();
    const volume = matchAudioContext.createGain();
    const start = now + index * 0.16;
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(0.12, start + 0.025);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
    oscillator.connect(volume);
    volume.connect(matchAudioContext.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.23);
  });
}

function showChatScreen() {
  document.getElementById("setupPanel").hidden = true;
  document.getElementById("chatPanel").hidden = false;
  document.body.classList.remove("setup-mode");
  document.body.classList.add("chat-mode");
  matchButton.textContent = "已配對";
  document.getElementById("matchStatus").textContent = "";
}

function showSetupScreen() {
  document.getElementById("chatPanel").hidden = true;
  document.getElementById("setupPanel").hidden = false;
  document.body.classList.remove("chat-mode");
  document.body.classList.add("setup-mode");
  matchButton.textContent = "開始匿名配對";
  matchButton.disabled = false;
  document.getElementById("matchStatus").textContent = "";
}

async function activateRoom(result) {
  partnerLeft = false;
  partnerPresenceSeen = false;
  clearTimeout(partnerLeaveTimer);
  $('partnerLeftNotice').hidden = true;
  ['messageInput', 'sendBtn', 'photoBtn', 'voiceBtn'].forEach((id) => { $(id).disabled = false; });
  showChatScreen();
  document.getElementById("matchStatus").textContent = "";
  activeRoomId = result.matched_room_id;
  partner = {
    nickname: result.partner_nickname || '今天的陌生人',
    gender: result.partner_gender,
    bio: result.partner_bio,
    avatar_path: result.partner_avatar_path
  };
  clearInterval(matchTimer);
  matchTimer = null;
  matchButton.disabled = false;
  matchButton.textContent = '已配對';
  let avatarUrl = null;
  if (partner.avatar_path) {
    try { avatarUrl = await signedMediaUrl(partner.avatar_path); }
    catch (error) { console.error('載入對方頭貼失敗', error); }
  }
  setChatHeader(partner.nickname, partner.bio, avatarUrl);
  setChatStatus('已配對，現在可以聊天', true);
  await loadMessages();
  await subscribeToRoom();
  playMatchSound();
  toast(`已配對成功，和 ${partner.nickname} 打聲招呼吧！`);
}

function readMatchResult(data) {
  const result = Array.isArray(data) ? data[0] : data;
  return result?.matched_room_id ? result : null;
}

async function pollForMatch() {
  if (!user) return;
  const { data, error } = await supabase.rpc('find_match');
  if (error) throw error;
  const match = readMatchResult(data);
  if (match) await activateRoom(match);
}

async function ensureProfile() {
  const gender = $('ownGender').value;
  if (!gender) {
    toast('請先選擇你的性別，才能進行配對。');
    $('ownGender').focus();
    return false;
  }
  const nickname = $('nicknameInput').value.trim();
  if (!nickname) {
    toast('請輸入匿名暱稱。');
    $('nicknameInput').focus();
    return false;
  }
  const safeNickname = nickname.slice(0, 30);
  const nextProfile = {
    user_id: user.id,
    nickname: safeNickname.slice(0, 30),
    gender,
    looking_for: selectedLookingFor(),
    bio: $('bio').value.trim().slice(0, 80) || null,
    avatar_path: profile?.avatar_path || null
  };
  if (pendingAvatarFile) {
    const avatarPath = `avatars/${user.id}/${crypto.randomUUID()}.${extensionFor(pendingAvatarFile)}`;
    const { error: uploadError } = await supabase.storage.from(MEDIA_BUCKET).upload(avatarPath, pendingAvatarFile, {
      contentType: pendingAvatarFile.type,
      upsert: false,
      cacheControl: '3600'
    });
    if (uploadError) throw uploadError;
    nextProfile.avatar_path = avatarPath;
  }
  const { data, error } = await supabase.from('profiles').upsert(nextProfile, { onConflict: 'user_id' }).select().single();
  if (error) throw error;
  profile = data;
  pendingAvatarFile = null;
  $('avatarFile').value = '';
  updateAvatarControls();
  localStorage.removeItem('whisper_profile_draft');
  $('profileSaveStatus').textContent = '已儲存';
  return true;
}

async function startMatching() {
  if (!user) return toast('連線尚未完成，請稍後再試。');
  if (activeRoomId) return toast('你目前已在聊天室中。');
  unlockMatchSound();
  matchButton.disabled = true;
  matchButton.textContent = '準備配對中…';
  try {
    const ready = await ensureProfile();
    if (!ready) {
      matchButton.disabled = false;
      matchButton.textContent = '開始匿名配對';
      return;
    }
    const { error: resetError } = await supabase.rpc('prepare_fresh_match');
    if (resetError) throw resetError;
    matchButton.textContent = '正在尋找聊天對象…';
    document.getElementById('matchStatus').textContent = '正在替你尋找聊天對象，配對成功後會自動進入聊天室。';
    renderEmptyState('正在配對中，請稍候…');
    await pollForMatch();
    if (!activeRoomId) {
      matchButton.textContent = '繼續尋找聊天對象…';
      matchTimer = setInterval(async () => {
        try { await pollForMatch(); }
        catch (error) { console.error(error); clearInterval(matchTimer); matchTimer = null; matchButton.disabled = false; matchButton.textContent = '開始匿名配對'; document.getElementById('matchStatus').textContent = '配對遇到問題，請再試一次。'; toast('配對遇到問題，請再試一次。'); }
      }, 2500);
    }
  } catch (error) {
    console.error('配對失敗', error);
    matchButton.disabled = false;
    matchButton.textContent = '開始匿名配對';
    setChatStatus('連線遇到問題');
    document.getElementById('matchStatus').textContent = '連線遇到問題，請稍後再試。';
    toast(error.message || '配對失敗，請稍後再試。');
  }
}

async function sendText() {
  const body = messageInput.value.trim();
  if (!body) return;
  if (partnerLeft) return toast('對方已離開，請繼續配對下一位。');
  if (body.length > 2000) return toast('訊息最多 2,000 字。');
  if (!activeRoomId) return toast('請先開始配對，再傳送訊息。');
  const { data, error } = await supabase.from('messages').insert({
    room_id: activeRoomId, sender_id: user.id, message_type: 'text', body
  }).select().single();
  if (error) return toast(error.message || '訊息傳送失敗。');
  messageInput.value = '';
  await renderMessage(data);
}

function extensionFor(file) {
  const known = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };
  return known[file.type] || file.name?.split('.').pop()?.toLowerCase() || 'bin';
}

async function sendMedia(file, type) {
  if (partnerLeft) return toast('對方已離開，請繼續配對下一位。');
  if (!activeRoomId) return toast('請先開始配對，再傳送媒體。');
  if (file.size > MAX_FILE_SIZE) return toast('檔案超過 5 MB，請選擇較小的檔案。');
  const path = `${activeRoomId}/${user.id}_${crypto.randomUUID()}.${extensionFor(file)}`;
  const { error: uploadError } = await supabase.storage.from(MEDIA_BUCKET).upload(path, file, {
    contentType: file.type || (type === 'image' ? 'image/jpeg' : 'audio/webm'),
    upsert: false,
    cacheControl: '3600'
  });
  if (uploadError) return toast(uploadError.message || '媒體上傳失敗。');
  const { data, error } = await supabase.from('messages').insert({
    room_id: activeRoomId, sender_id: user.id, message_type: type, media_path: path
  }).select().single();
  if (error) return toast(error.message || '媒體已上傳，但訊息儲存失敗。');
  await renderMessage(data);
  toast(type === 'image' ? '照片已傳送' : '語音已傳送');
}

async function loadProfile() {
  const { data, error } = await supabase.from('profiles').select('*').eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  profile = data;
  if (profile) {
    setNickname(profile.nickname);
    $('ownGender').value = profile.gender || '';
    $('bio').value = profile.bio || '';
    updatePreference(profile.looking_for || 'any');
    if (profile.avatar_path) {
      const { data: avatar } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(profile.avatar_path, 3600);
      if (avatar?.signedUrl) $('avatarBox').innerHTML = `<img src="${escapeHtml(avatar.signedUrl)}" alt="頭貼">`;
    }
  }
  updateAvatarControls();
  const draftText = localStorage.getItem('whisper_profile_draft');
  if (draftText) {
    try {
      const draft = JSON.parse(draftText);
      if (draft.nickname !== undefined) $('nicknameInput').value = draft.nickname;
      if (draft.bio !== undefined) $('bio').value = draft.bio;
      if (draft.gender !== undefined) $('ownGender').value = draft.gender;
      if (draft.looking_for) updatePreference(draft.looking_for);
      $('profileSaveStatus').textContent = '有尚未儲存的修改';
    } catch { localStorage.removeItem('whisper_profile_draft'); }
  }
}

async function initialize() {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData.session?.user) {
      user = sessionData.session.user;
    } else {
      const { data, error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
      user = data.user;
    }
    await loadProfile();
    setChatStatus('尚未配對');
    renderEmptyState('點左側「開始匿名配對」，配對成功後就能開始聊天。');
    $('connectionStatus').textContent = '已匿名連線';
  } catch (error) {
    console.error('初始化失敗', error);
    $('connectionStatus').textContent = '連線失敗';
    setChatStatus('請重新整理頁面後再試');
    renderEmptyState('目前無法連線到聊天室，請稍後重整頁面。');
    toast(error.message || '連線失敗，請稍後再試。');
  }
}

document.querySelectorAll('[data-group="gender"]').forEach((chip) => {
  chip.addEventListener('click', async () => {
    updatePreference(chip.dataset.value);
    if (user && profile) {
      try { await ensureProfile(); } catch (error) { toast(error.message || '偏好儲存失敗。'); }
    }
  });
});

document.getElementById('matchBtn').addEventListener('click', () => {
  if (activeRoomId) showChatScreen();
  else void startMatching();
});
document.getElementById('leaveChatBtn').addEventListener('click', () => { void leaveCurrentChat(); });
document.getElementById('blockPartnerBtn').addEventListener('click', () => { void blockCurrentPartner(); });
document.getElementById('nextMatchBtn').addEventListener('click', () => { void startNextMatch(); });
function saveProfileDraft() {
  const draft = {
    nickname: $('nicknameInput').value,
    bio: $('bio').value,
    gender: $('ownGender').value,
    looking_for: selectedLookingFor()
  };
  localStorage.setItem('whisper_profile_draft', JSON.stringify(draft));
  $('profileSaveStatus').textContent = '有尚未儲存的修改';
}

$('nicknameInput').addEventListener('input', saveProfileDraft);
$('bio').addEventListener('input', saveProfileDraft);
$('ownGender').addEventListener('change', saveProfileDraft);
$('saveProfileBtn').addEventListener('click', async () => {
  if (!user) {
    saveProfileDraft();
    toast('正在連線，修改已暫存在此裝置，稍後請再按儲存。');
    return;
  }
  const button = $('saveProfileBtn');
  button.disabled = true;
  button.textContent = '儲存中…';
  try {
    const saved = await ensureProfile();
    if (saved) toast('暱稱與自我介紹已儲存。');
  } catch (error) {
    console.error('儲存個人資料失敗', error);
    $('profileSaveStatus').textContent = '儲存失敗，請確認性別與網路連線後重試';
    toast('個人資料儲存失敗，請稍後再試。');
  } finally {
    button.disabled = false;
    button.textContent = '儲存';
  }
});

$('avatarBox').addEventListener('click', () => $('avatarFile').click());
$('avatarFile').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) return toast('請選擇 JPG、PNG、WebP 或 GIF 圖片。');
  if (file.size > MAX_FILE_SIZE) return toast('頭貼請控制在 5 MB 內。');
  const url = URL.createObjectURL(file);
  pendingAvatarFile = file;
  $('avatarBox').innerHTML = `<img src="${escapeHtml(url)}" alt="頭貼預覽">`;
  updateAvatarControls();
  $('profileSaveStatus').textContent = '頭貼尚未儲存';
  toast('頭貼已選擇，按「儲存」後配對對象就能看到。');
});
$('removeAvatarBtn').addEventListener('click', async () => {
  if (!(pendingAvatarFile || profile?.avatar_path)) return;
  if (!window.confirm('確定刪除目前的頭貼嗎？刪除後無法復原。')) return;
  const button = $('removeAvatarBtn');
  const savedPath = profile?.avatar_path;
  button.disabled = true;
  button.textContent = '刪除中…';
  try {
    if (savedPath) {
      const { error: removeError } = await supabase.storage.from(MEDIA_BUCKET).remove([savedPath]);
      if (removeError) throw removeError;
      const { error: profileError } = await supabase.from('profiles').update({ avatar_path: null }).eq('user_id', user.id);
      if (profileError) throw profileError;
      profile = { ...profile, avatar_path: null };
    }
    pendingAvatarFile = null;
    $('avatarFile').value = '';
    $('avatarBox').textContent = '＋';
    $('profileSaveStatus').textContent = '頭貼已刪除';
    toast('頭貼已刪除。');
  } catch (error) {
    console.error('刪除頭貼失敗', error);
    toast(error.message || '頭貼刪除失敗，請稍後再試。');
  } finally {
    button.textContent = '刪除頭貼';
    updateAvatarControls();
  }
});
$('sendBtn').addEventListener('click', () => { void sendText(); });
messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); void sendText(); }
});
$('photoBtn').addEventListener('click', () => $('photoFile').click());
$('photoFile').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) await sendMedia(file, 'image');
});
$('voiceBtn').addEventListener('click', async () => {
  if (!activeRoomId) return toast('請先開始配對，再傳送語音。');
  if (recorder?.state === 'recording') {
    recorder.stop();
    $('voiceBtn').textContent = '♫';
    $('voiceBtn').classList.remove('recording');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('目前的瀏覽器不支援錄音。');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordingChunks = [];
    const mimeCandidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    const preferredMime = mimeCandidates.find((mimeType) => MediaRecorder.isTypeSupported?.(mimeType)) || '';
    recorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);
    const currentRecorder = recorder;
    recorder.ondataavailable = (event) => { if (event.data.size) recordingChunks.push(event.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      const recordedType = recordingChunks.find((chunk) => chunk.type)?.type || currentRecorder.mimeType || preferredMime;
      if (!recordedType || !recordingChunks.length) {
        toast('沒有錄到可傳送的語音，請再試一次。');
        return;
      }
      const audioType = recordedType.split(';')[0];
      const extension = extensionFor({ type: audioType, name: '' });
      const file = new File(recordingChunks, `voice-${Date.now()}.${extension}`, { type: audioType });
      await sendMedia(file, 'audio');
    };
    recorder.start();
    $('voiceBtn').textContent = '■';
    $('voiceBtn').classList.add('recording');
    toast('錄音中，再按一次停止並傳送。');
  } catch (error) {
    toast(error.name === 'NotAllowedError' ? '請允許瀏覽器使用麥克風。' : '無法啟動錄音。');
  }
});
void initialize();
