"use client";

export type PortalLang = "en" | "tg";

/**
 * Bilingual English / Tajik dictionary for the /portal driver app.
 * Reuses established terms from ingest/telegram_bot.py where available.
 * Lines marked `// REVIEW_TG` have domain-specific trucking terms the owner should verify.
 */
export const PORTAL_STRINGS = {
  // Header & navigation tabs
  hi: { en: "Hi", tg: "Салом" },
  appName: { en: "ABN Driver", tg: "ABN Роҳ" }, // REVIEW_TG: "ABN Driver" brand/app subtitle
  noActiveLoadShort: { en: "No active load", tg: "Бори фаъол нест" },
  truckLabel: { en: "Truck", tg: "Мошин" },
  loadWord: { en: "Load", tg: "Бор" },
  installApp: { en: "Install app", tg: "Насб кардан" },
  tabLoad: { en: "Load", tg: "Бор" },
  tabPapers: { en: "Papers", tg: "Ҳуҷҷатҳо" },
  tabTracking: { en: "Tracking", tg: "Пайгирӣ" }, // REVIEW_TG: "Tracking" tab label
  tabPay: { en: "Pay", tg: "Маош" }, // REVIEW_TG: "Pay" tab label
  tabMore: { en: "More", tg: "Бештар" },
  languageLabel: { en: "Language", tg: "Забон" },

  // Offline & outbox
  offlineMode: {
    en: "Offline mode — taps & photos are saved locally on this phone.",
    tg: "Бе интернет — тугмаҳо ва аксҳо дар телефон нигоҳ дошта мешаванд.",
  },
  queuedSingular: { en: "1 item queued in offline outbox", tg: "1 амал дар навбати фиристодан" },
  queuedPlural: { en: "items queued in offline outbox", tg: "амал дар навбати фиристодан" },
  syncNow: { en: "Sync now", tg: "Ҳозир фирист" },
  syncing: { en: "Syncing…", tg: "Фиристода истодааст…" },
  syncedPrefix: { en: "Synced", tg: "Фиристода шуд:" },
  showingSavedFrom: {
    en: "Showing saved load from",
    tg: "Бори захирашуда нишон дода мешавад аз",
  },
  changesSyncLater: {
    en: "Changes will sync when signal returns.",
    tg: "Тағйирот ҳангоми пайдо шудани алоқа фиристода мешаванд.",
  },
  savedOfflineSync: {
    en: "Saved offline — will sync automatically when signal returns.",
    tg: "Бе интернет сабт шуд — бо пайдо шудани алоқа фиристода мешавад.",
  },

  // Install guide
  addHomeTitle: {
    en: "Add ABN Driver to Home Screen",
    tg: "ABN Driver-ро ба экрани асосӣ монед",
  },
  addHomeShort: {
    en: "Opens straight to your load, even without signal.",
    tg: "Рост ба бори шумо кушода мешавад, ҳатто бе интернет.",
  },
  installBtn: { en: "Install", tg: "Насб" },
  howBtn: { en: "How", tg: "Чӣ тавр" },
  installedBadge: { en: "Installed", tg: "Насб шуд" },
  installedNote: {
    en: "Running in app mode. Opens straight to your loads and stays available offline.",
    tg: "Дар ҳолати барнома кор мекунад. Рост ба бор меравад ва бе интернет кор мекунад.",
  },
  installIntro: {
    en: "Install ABN Driver on your phone so it opens full-screen directly on your load, even with weak or no signal.",
    tg: "Барномаро ба телефон насб кунед, то рост ба бори шумо кушода шавад, ҳатто бе интернет.",
  },
  installBigBtn: { en: "Install ABN Driver", tg: "Насби ABN Driver" },
  iosTitle: { en: "iPhone (Safari)", tg: "iPhone (Safari)" },
  iosStep1: { en: "Open this page in Safari.", tg: "Ин саҳифаро дар Safari кушоед." },
  iosStep2: {
    en: "Tap Share (square with up arrow) at the bottom.",
    tg: "Дар поён тугмаи Share (мураббаъ бо тирча ба боло)-ро пахш кунед.", // REVIEW_TG
  },
  iosStep3: {
    en: "Tap Add to Home Screen, then Add.",
    tg: "Add to Home Screen ва баъд Add-ро интихоб кунед.", // REVIEW_TG: keeping iOS English button names
  },
  androidTitle: { en: "Android (Chrome)", tg: "Android (Chrome)" },
  androidStep1: { en: "Tap the ⋮ menu in the top-right corner.", tg: "Дар кунҷи рости боло ⋮-ро пахш кунед." },
  androidStep2: {
    en: "Tap Add to Home screen (or Install app).",
    tg: "Add to Home screen (ё Install app)-ро интихоб кунед.",
  },
  androidStep3: { en: "Tap Install.", tg: "Install-ро пахш кунед." },

  // Announcements & alerts
  fromOffice: { en: "From the office", tg: "Аз офис" },
  officeSender: { en: "Office", tg: "Офис" },
  iReadIt: { en: "I read it", tg: "Хондам" },
  saving: { en: "Saving…", tg: "Сабт шуда истодааст…" },
  youConfirmed: { en: "You confirmed this", tg: "Шумо тасдиқ кардед:" },
  podMissingPrefix: { en: "POD missing:", tg: "POD фиристода нашудааст:" },
  uploadPodArrow: { en: "Upload POD →", tg: "Фиристодани POD →" },
  moreCount: { en: "more", tg: "дигар" },

  // Load & stops
  noLoadsTitle: { en: "No loads right now", tg: "Ҳоло бори фаъол нест" },
  noLoadsSub: {
    en: "New loads from dispatch show up here (and you get a notification).",
    tg: "Борҳои нав аз диспетчер дар ин ҷо пайдо мешаванд.",
  },
  refsLabel: { en: "Refs:", tg: "Рақамҳо:" },
  instructionsLabel: { en: "Instructions:", tg: "Супориш:" },
  pickupUpper: { en: "PICKUP", tg: "БОРГИРӢ" },
  deliveryUpper: { en: "DELIVERY", tg: "БОРФАРОРӢ" },
  stopUpper: { en: "STOP", tg: "ИСТГОҲ" },
  appointmentLabel: { en: "Appointment:", tg: "Вақти таъиншуда:" },
  arrivedLabel: { en: "Arrived", tg: "Расид" },
  onTimeWord: { en: "on time", tg: "дар вақташ" },
  minLateWord: { en: "min late", tg: "дақ дер" },
  leftWord: { en: "left", tg: "рафт" },
  doorWord: { en: "door", tg: "дарвоза" },
  mapBtn: { en: "Map", tg: "Харита" },
  iArrived: { en: "I arrived", tg: "Ман расидам" },
  iLeft: { en: "I left", tg: "Ман рафтам" },
  doneBadge: { en: "Done", tg: "Анҷом" },
  leftSavedOffline: { en: "Left (saved offline)", tg: "Рафтам (бе интернет сабт)" },
  arrivedSavedOffline: {
    en: "Arrival saved offline — tap I left when ready.",
    tg: "Расидан бе интернет сабт шуд — вақти рафтан «Ман рафтам»-ро пахш кунед.",
  },
  sendPaperworkBtn: { en: "Send paperwork", tg: "Фиристодани ҳуҷҷат" },
  messageOffice: { en: "Message the office", tg: "Паём ба диспетчер" },
  messagePlaceholder: {
    en: "Running late, detention, problem…",
    tg: "Дер мемонам, интизорӣ, мушкилӣ…",
  },
  sendBtn: { en: "Send", tg: "Фиристодан" },
  sending: { en: "Sending…", tg: "Фиристода истодааст…" },
  needsSignalNote: { en: "Needs signal to send a text note.", tg: "Барои фиристодани паём интернет лозим аст." },
  sentDispatch: { en: "Sent to dispatch ✓", tg: "Ба диспетчер фиристода шуд ✓" },
  youTag: { en: "(you)", tg: "(шумо)" },
  nextLoads: { en: "Next loads", tg: "Борҳои оянда" },
  pickupWord: { en: "pickup", tg: "боргирӣ" },

  // Papers
  docBol: { en: "BOL", tg: "BOL · Борнома" },
  docPod: { en: "POD", tg: "POD · Бо имзо" },
  docLumper: { en: "Lumper", tg: "Lumper · Борфаророн" }, // REVIEW_TG
  docScale: { en: "Scale", tg: "Scale · Тарозу" },
  docReceipt: { en: "Receipt", tg: "Receipt · Чек" },
  noLoadsForPapers: { en: "No loads to attach papers to yet.", tg: "Ҳоло боре барои фиристодани ҳуҷҷат нест." },
  takePhotoBtn: { en: "Take photo / choose file", tg: "Акс гирифтан / интихоби файл" },
  compressingSending: { en: "Compressing & sending…", tg: "Омода ва фиристода истодааст…" },
  sentOfficeOk: { en: "Sent to the office ✓", tg: "Ба офис фиристода шуд ✓" },
  savedOutboxUpload: {
    en: "Saved in offline outbox — will upload automatically when online.",
    tg: "Бе интернет сабт шуд — бо пайдо шудани интернет фиристода мешавад.",
  },
  uploadFailed: { en: "Upload failed — try again", tg: "Фиристодан нашуд — боз санҷед" },
  sentLabel: { en: "Sent:", tg: "Фиристода шуд:" },
  recentLoadsPods: { en: "Recent loads & PODs", tg: "Борҳои охир ва POD" },
  podSent: { en: "POD sent", tg: "POD фиристода шуд" },
  uploadPodBtn: { en: "Upload POD", tg: "Фиристодани POD" },
  activeWord: { en: "active", tg: "фаъол" },
  needsPodWord: { en: "needs POD", tg: "POD лозим" },

  // Tracking tab & G9 location sharing
  onlineBadge: { en: "Online", tg: "Онлайн" },
  offlineBadge: { en: "Offline", tg: "Бе интернет" },
  assignedTruck: { en: "Assigned truck", tg: "Мошини таъиншуда" },
  noTruckAssigned: { en: "No truck assigned", tg: "Мошин таъин нашудааст" },
  activeLoadLabel: { en: "Active load:", tg: "Бори фаъол:" },
  sharingLocationSign: { en: "Sharing location", tg: "Макон фиристода мешавад" }, // REVIEW_TG
  stopSharingBtn: { en: "Stop", tg: "Қатъ" },
  shareLocationTitle: { en: "Share location while app is open", tg: "Фиристодани макон ҳангоми кушода будани барнома" }, // REVIEW_TG
  shareLocationOff: { en: "Off until you agree", tg: "Хомӯш то розигии шумо" },
  shareLocationOn: { en: "Sharing live points", tg: "Нуқтаҳои макон фиристода мешаванд" },
  turnOnSharing: { en: "I agree — Start sharing location", tg: "Розиам — Фиристодани маконро сар кунед" }, // REVIEW_TG
  turnOffSharing: { en: "Stop sharing location", tg: "Қатъи фиристодани макон" },
  shareWhoSeesTitle: { en: "Who sees it and when:", tg: "Кӣ ва кай мебинад:" },
  shareWhoSeesBody: {
    en: "Your dispatch team and live fleet map see your truck's location only while this switch is ON and ABN Driver is open. Hardware ELD/GPS stays primary whenever fresh. Sharing stops automatically when you sign out.",
    tg: "Диспетчерҳо ва харитаи ширкат макони мошини шуморо танҳо вақте мебинанд, ки ин тугма фаъол ва барномаи ABN Driver кушода аст. Агар GPS-и мошин кор кунад, он аввалият дорад. Ҳангоми баромадан (Sign out) худкор қатъ мешавад.", // REVIEW_TG
  },
  trackingHonestPrefix: { en: "Important web-app limit:", tg: "Маҳдудияти муҳими браузер:" }, // REVIEW_TG
  trackingHonestBody: {
    en: "A web app cannot track when your phone screen is locked or while another app such as Google Maps is in front. When switching to navigation, updates pause until you return here.",
    tg: "Барномаи веб ҳангоми қулф будани экран ё кушода будани барномаи дигар (масалан Google Maps) маконро пайгирӣ карда наметавонад. Ҳангоми кушодани харита, фиристодан то баргаштан муваққатан меистад.", // REVIEW_TG
  },
  lastSeenPhone: { en: "Phone last seen:", tg: "Макони охирини телефон:" }, // REVIEW_TG
  lastSeenEld: { en: "Truck ELD/GPS:", tg: "GPS / ELD-и мошин:" }, // REVIEW_TG
  notSharedYet: { en: "Not shared yet", tg: "Ҳоло фиристода нашудааст" },
  wakeLockActive: { en: "Screen kept awake while sharing", tg: "Экран ҳангоми мубодила бедор мемонад" }, // REVIEW_TG
  wakeLockUnavailable: { en: "Keep your screen on manually while sharing", tg: "Экранро ҳангоми фиристодан фаъол нигоҳ доред" }, // REVIEW_TG
  gpsQueuedSuffix: { en: "point(s) queued offline", tg: "нуқта дар навбати офлайн" }, // REVIEW_TG
  gpsPermDenied: {
    en: "Location permission was denied. Allow location in browser/phone settings and try again.",
    tg: "Дастрасӣ ба макон рад шуд. Дар танзимоти браузер ё телефон иҷозат диҳед.",
  },
  gpsNoBrowser: {
    en: "This browser does not support live location.",
    tg: "Ин браузер макони зиндаро дастгирӣ намекунад.",
  },
  gpsNoTruckWarn: {
    en: "Assign a truck/load first so location points attach to your truck.",
    tg: "Аввал ба шумо мошин ё бор таъин шавад.", // REVIEW_TG
  },
  stopStamps: { en: "This load's stop stamps", tg: "Вақтҳои ин бор" },

  // Pay tab
  myPay: { en: "My pay", tg: "Маоши ман" },
  noSettlements: {
    en: "Settlements appear here after the office approves them.",
    tg: "Ҳисобномаҳо пас аз тасдиқи офис дар ин ҷо пайдо мешаванд.", // REVIEW_TG: "Ҳисобномаҳо" for settlements
  },
  paidBadge: { en: "paid", tg: "пардохт шуд" },
  approvedBadge: { en: "approved", tg: "тасдиқ шуд" },
  statementBtn: { en: "Statement", tg: "Ҳисобот" }, // REVIEW_TG
  advancesDeposits: { en: "Advances and deposits", tg: "Аванс ва пасандозҳо" }, // REVIEW_TG
  balanceLabel: { en: "Balance:", tg: "Баланс:" },

  // Days off & Accident & Account
  daysOffTitle: { en: "Days off", tg: "Рӯзҳои истироҳат" },
  waitingOffice: { en: "waiting for the office", tg: "интизори ҷавоб" },
  notApproved: { en: "not approved", tg: "тасдиқ нашуд" },
  cancelBtn: { en: "Cancel", tg: "Бекор кардан" },
  askDaysOff: { en: "Ask for days off", tg: "Дархости истироҳат" },
  sendToOffice: { en: "Send to the office", tg: "Ба офис фиристодан" },
  firstDay: { en: "First day", tg: "Рӯзи аввал" },
  lastDay: { en: "Last day (empty = one day)", tg: "Рӯзи охир (холӣ = як рӯз)" },
  noteOptional: { en: "Note (optional)", tg: "Эзоҳ (ихтиёрӣ)" },
  accidentTitle: { en: "I had an accident", tg: "Ба садама дучор шудам" }, // REVIEW_TG
  accStep1: {
    en: "Stop and make the scene safe. If anyone is hurt, call 911 first.",
    tg: "Мошинро нигоҳ доред ва ҷойро бехатар кунед. Агар касе осеб дида бошад, аввал ба 911 занг занед.", // REVIEW_TG
  },
  accStep2Prefix: { en: "Call the police, then the office:", tg: "Ба полис ва баъд ба офис занг занед:" },
  accStep2NoPhone: { en: "Call the police, then the office.", tg: "Ба полис ва баъд ба офис занг занед." },
  accStep3: {
    en: "Take photos: all vehicles, plates, damage, the road, the other driver's license and insurance.",
    tg: "Акс гиред: ҳамаи мошинҳо, рақамҳо, зарар, роҳ, ҳуҷҷати ронандаи дигар ва суғурта.",
  },
  accStep4: {
    en: "Get names and phone numbers of witnesses. Don't discuss who was at fault.",
    tg: "Ному рақами шоҳидонро гиред. Дар бораи кӣ гунаҳкор аст баҳс накунед.",
  },
  accStep5: {
    en: "Stay available: you may need a test within 2 hours.",
    tg: "Дар алоқа бошед: мумкин аст дар давоми 2 соат тест лозим шавад.", // REVIEW_TG
  },
  accSent: { en: "The office has been told. Keep your phone on.", tg: "Ба офис хабар дода шуд. Телефонро кушода монед." },
  accOfflineErr: {
    en: "Not sent: no connection. Call the office.",
    tg: "Фиристода нашуд: интернет нест. Ба офис занг занед.",
  },
  accWhat: { en: "What happened", tg: "Чӣ шуд" },
  accWhere: { en: "Where (road, mile marker, city)", tg: "Дар куҷо (роҳ, мил, шаҳр)" },
  accHurt: { en: "Someone is hurt", tg: "Касе осеб дидааст" },
  accTow: { en: "A vehicle has to be towed", tg: "Мошинро кашола (tow) кардан лозим" }, // REVIEW_TG
  accSubmit: { en: "Tell the office now", tg: "Ҳозир ба офис хабар диҳед" },
  accountBtn: { en: "Account", tg: "Ҳисоб" },
  signOutBtn: { en: "Sign out", tg: "Баромадан" },

  // G10 Contextual check-in questions
  pickupInfoSaved: { en: "Pickup info ✓", tg: "Маълумоти боргирӣ ✓" },
  editBtn: { en: "Edit", tg: "Ислоҳ" },
  closeBtn: { en: "Close", tg: "Пӯшидан" },
  atPickupTitle: { en: "At pickup · load details", tg: "Дар боргирӣ · маълумоти бор" },
  trailerNum: { en: "Trailer #", tg: "Трейлер №" },
  sealNum: { en: "Seal #", tg: "Пломба №" }, // REVIEW_TG
  piecesLabel: { en: "Pieces / pallets", tg: "Қуттӣ / паллет" },
  weightLabel: { en: "Weight (lbs)", tg: "Вазн (lbs)" },
  reeferTempLabel: { en: "Reefer set temp (°F)", tg: "Ҳарорати яхдон (°F)" }, // REVIEW_TG
  addReeferTemp: { en: "+ Add reefer set temp", tg: "+ Ҳарорати яхдон" },
  savePickupBtn: { en: "Save pickup info", tg: "Сабти маълумоти боргирӣ" },
  pickupSavedOk: { en: "Pickup info sent to dispatch ✓", tg: "Ба диспетчер фиристода шуд ✓" },
  atThisStop: { en: "At this stop", tg: "Дар ин истгоҳ" },
  waitingBtn: { en: "Waiting", tg: "Интизорӣ" },
  loadingBtn: { en: "Loading", tg: "Боркунӣ" },
  unloadingBtn: { en: "Unloading", tg: "Борфарорӣ" },
  dockDoorPlaceholder: { en: "Dock door (e.g. 14)", tg: "Дарвоза / Dock (мас. 14)" },
  updateBtn: { en: "Update", tg: "Сабт" },
  stopStatusSaved: { en: "Stop status sent to dispatch ✓", tg: "Ҳолати истгоҳ фиристода шуд ✓" },
  onTheRoad: { en: "On the road", tg: "Дар роҳ" },
  onTimeBtn: { en: "On time", tg: "Дар вақташ" },
  runningLateBtn: { en: "Running late", tg: "Дер мемонам" },
  markedOnTime: { en: "Marked On time ✓", tg: "Дар вақташ қайд шуд ✓" },
  howLate: { en: "How late?", tg: "Чанд дақиқа дер?" },
  whyLate: { en: "Why?", tg: "Сабаб?" },
  optionalNote: { en: "Optional note…", tg: "Эзоҳ (ихтиёрӣ)…" },
  sendLateUpdate: { en: "Send late update", tg: "Фиристодани хабари дермонӣ" },
  atDelivery: { en: "At delivery", tg: "Дар борфарорӣ" },
  takePodPhoto: { en: "Take POD photo", tg: "Акси POD гирифтан" },
  damageShortageQ: { en: "Damage / shortage?", tg: "Зарар ё камбудӣ?" }, // REVIEW_TG
  damageShortageOk: { en: "Damage / shortage ✓", tg: "Зарар / камбудӣ ✓" },
  lumperPaidQ: { en: "Lumper paid?", tg: "Пул ба борфарор (lumper)?" }, // REVIEW_TG
  lumperPaidOk: { en: "Lumper paid ✓", tg: "Lumper пардохт шуд ✓" },
  whatDamaged: { en: "What was damaged or short?", tg: "Чӣ осеб дид ё кам аст?" },
  lumperAmountPlaceholder: { en: "Lumper $ amount", tg: "Маблағи lumper ($)" },
  receiptPhotoBtn: { en: "Receipt photo", tg: "Акси чек" },
  sendDeliveryDetails: { en: "Send delivery details", tg: "Фиристодани маълумоти борфарорӣ" },
  deliverySavedOk: { en: "Delivery details sent to dispatch ✓", tg: "Ба диспетчер фиристода шуд ✓" },
  whenEmptyTitle: { en: "When empty · ready for next load?", tg: "Пас аз холӣ шудан · омода ба бори нав?" },
  readyNow: { en: "Ready now", tg: "Ҳозир омода" },
  needRest: { en: "Need rest first", tg: "Аввал истироҳат лозим" },
  hoursLeftLabel: { en: "Hours left (HOS)", tg: "Соатҳои боқимонда (HOS)" }, // REVIEW_TG
  orHoursPlaceholder: { en: "Or type hours left", tg: "Ё соатро нависед" },
  whereToGoLabel: { en: "Where do you want to go?", tg: "Ба куҷо рафтан мехоҳед?" },
  destPlaceholder: { en: "City, state, or region (e.g. Dallas, TX)", tg: "Шаҳр, штат ё минтақа" },
  sendAvailability: { en: "Send availability", tg: "Фиристодани омодагӣ" },
  availabilitySavedOk: { en: "Availability sent to dispatch ✓", tg: "Омодагӣ фиристода шуд ✓" },
  dailyCheckDone: { en: "Daily check ✓", tg: "Санҷиши рӯзона ✓" },
  reportEditBtn: { en: "Report issue / Edit", tg: "Мушкилӣ / Ислоҳ" },
  dailyTruckTitle: { en: "Daily · Truck", tg: "Рӯзона · Мошин" },
  hideBtn: { en: "Hide", tg: "Пинҳон" },
  odometerPlaceholder: { en: "Current odometer", tg: "Пробеги ҳозира (odometer)" }, // REVIEW_TG
  saveBtn: { en: "Save", tg: "Сабт" },
  reportProblemBtn: { en: "Report a truck problem", tg: "Хабар дар бораи мушкилии мошин" },
  cancelProblemBtn: { en: "Cancel truck problem", tg: "Бекор кардани хабар" },
  problemSummaryPlaceholder: { en: "Short summary (e.g. Low tire pressure)", tg: "Хулосаи кӯтоҳ (мас. шина)" },
  problemDetailsPlaceholder: { en: "Details for maintenance…", tg: "Маълумот барои усто…" },
  addPhotoProblem: { en: "Add photo of problem (optional)", tg: "Акси мушкилӣ (ихтиёрӣ)" },
  sendTruckReport: { en: "Send truck report", tg: "Фиристодани хабари мошин" },
} as const;

export type PortalKey = keyof typeof PORTAL_STRINGS;

export function pt(key: PortalKey, lang: PortalLang): string {
  return PORTAL_STRINGS[key][lang];
}

export const REASON_OPTIONS: { en: string; tg: string }[] = [
  { en: "Traffic", tg: "Тирбандӣ" }, // REVIEW_TG
  { en: "Weather", tg: "Обу ҳаво" },
  { en: "Shipper delay", tg: "Таъхири боргирӣ" },
  { en: "ELD / break", tg: "ELD / танаффус" },
  { en: "Truck issue", tg: "Мушкилии мошин" },
];

export const DEST_OPTIONS: { en: string; tg: string }[] = [
  { en: "Home", tg: "Хона" },
  { en: "Midwest", tg: "Midwest" },
  { en: "South", tg: "South" },
  { en: "East", tg: "East" },
  { en: "West", tg: "West" },
  { en: "Anywhere", tg: "Ҳар ҷо" },
];

export const PROBLEM_OPTIONS: { en: string; tg: string }[] = [
  { en: "Tires", tg: "Шинаҳо" },
  { en: "Lights", tg: "Чароғҳо" },
  { en: "Brakes", tg: "Тормоз" },
  { en: "Reefer", tg: "Яхдон (Reefer)" }, // REVIEW_TG
  { en: "Engine", tg: "Мотор" },
  { en: "Leak", tg: "Резиш (равған/об)" }, // REVIEW_TG
];

export const STATUS_TG: Record<string, string> = {
  assigned: "Таъин шуд",
  dispatched: "Фиристода шуд",
  in_transit: "Дар роҳ",
  at_pickup: "Дар боргирӣ",
  picked_up: "Бор гирифта шуд",
  at_delivery: "Дар борфарорӣ",
  delivered: "Расонида шуд",
  completed: "Анҷом ёфт",
};
