'use strict';

const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const state = { repos: [], repo: null, tab: 'overview', filePath: '', fileRequest: 0, busy: false, search: '', sort: 'updated', language: '', status: '', mode: 'repos', codeQuery: '', page: 1, perPage: 20, adminPath: '', admin: null, adminSection: 'overview', ref: '', refs: null, versions: [], site: {}, tree: null, markdownView: 'preview', lineAnchor: null };
const date = value => value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'Unknown';
const dateTime = value => value ? new Date(value).toLocaleString() : 'Not yet';
const size = value => value < 1024 ? `${value} B` : value < 1048576 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1048576).toFixed(1)} MB`;
const base = repo => `/api/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
const emojiMap = {
  'bowtie': '🎩', 'smile': '😄', 'laughing': '😆', 'blush': '😊', 'smiley': '😃', 'relaxed': '☺️', 'smirk': '😏', 'heart_eyes': '😍', 'kissing_heart': '😘', 'kissing_closed_eyes': '😚', 'flushed': '😳', 'relieved': '😌', 'satisfied': '😆', 'grin': '😁', 'wink': '😉', 'stuck_out_tongue_winking_eye': '😜', 'stuck_out_tongue_closed_eyes': '😝', 'grinning': '😀', 'kissing': '😗', 'kissing_smiling_eyes': '😙', 'stuck_out_tongue': '😛', 'sleeping': '😴', 'worried': '😟', 'frowning': '☹️', 'anguished': '😧', 'open_mouth': '😮', 'grimacing': '😬', 'confused': '😕', 'hushed': '😯', 'expressionless': '😑', 'unamused': '😒', 'sweat_smile': '😅', 'sweat': '😓', 'disappointed_relieved': '😥', 'weary': '😩', 'pensive': '😔', 'disappointed': '😞', 'confounded': '😖', 'fearful': '😨', 'cold_sweat': '😰', 'persevere': '😣', 'cry': '😢', 'sob': '😭', 'joy': '😂', 'astonished': '😲', 'scream': '😱', 'tired_face': '😫', 'angry': '😠', 'rage': '😡', 'triumph': '😤', 'sleepy': '😪', 'yum': '😋', 'mask': '😷', 'sunglasses': '😎', 'dizzy_face': '😵', 'imp': '👿', 'smiling_imp': '😈', 'neutral_face': '😐', 'no_mouth': '😶', 'innocent': '😇', 'alien': '👽', 'yellow_heart': '💛', 'blue_heart': '💙', 'purple_heart': '💜', 'heart': '❤️', 'green_heart': '💚', 'broken_heart': '💔', 'heartbeat': '💓', 'heartpulse': '💗', 'two_hearts': '💕', 'revolving_hearts': '💞', 'cupid': '💘', 'sparkling_heart': '💖', 'sparkles': '✨', 'star': '⭐', 'star2': '🌟', 'dizzy': '💫', 'boom': '💥', 'collision': '💥', 'anger': '💢', 'exclamation': '❗', 'question': '❓', 'grey_exclamation': '❕', 'grey_question': '❔', 'zzz': '💤', 'dash': '💨', 'sweat_drops': '💦', 'notes': '🎶', 'musical_note': '🎵', 'fire': '🔥', 'hankey': '💩', 'poop': '💩', 'shit': '💩', '+1': '👍', 'thumbsup': '👍', '-1': '👎', 'thumbsdown': '👎', 'ok_hand': '👌', 'punch': '👊', 'facepunch': '👊', 'fist': '✊', 'v': '✌️', 'wave': '👋', 'hand': '✋', 'raised_hand': '✋', 'open_hands': '👐', 'point_up': '☝️', 'point_down': '👇', 'point_left': '👈', 'point_right': '👉', 'raised_hands': '🙌', 'pray': '🙏', 'point_up_2': '👆', 'clap': '👏', 'muscle': '💪', 'metal': '🤘', 'fu': '🖕', 'walking': '🚶', 'runner': '🏃', 'running': '🏃', 'couple': '👫', 'family': '👨‍👩‍👧‍👦', 'two_men_holding_hands': '👬', 'two_women_holding_hands': '👭', 'dancer': '💃', 'dancers': '👯', 'ok_woman': '🙆', 'no_good': '🙅', 'information_desk_person': '💁', 'raising_hand': '🙋', 'bride_with_veil': '👰', 'person_with_pouting_face': '🙎', 'person_frowning': '🙍', 'bow': '🙇', 'couplekiss': '💏', 'couple_with_heart': '💑', 'massage': '💆', 'haircut': '💇', 'nail_care': '💅', 'boy': '👦', 'girl': '👧', 'woman': '👩', 'man': '👨', 'baby': '👶', 'older_woman': '👵', 'older_man': '👴', 'person_with_blond_hair': '👱', 'man_with_gua_pi_mao': '👲', 'man_with_turban': '👳', 'construction_worker': '👷', 'cop': '👮', 'angel': '👼', 'princess': '👸', 'smiley_cat': '😺', 'smile_cat': '😸', 'heart_eyes_cat': '😻', 'kissing_cat': '😽', 'smirk_cat': '😼', 'scream_cat': '🙀', 'crying_cat_face': '😿', 'joy_cat': '😹', 'pouting_cat': '😾', 'japanese_ogre': '👹', 'japanese_goblin': '👺', 'see_no_evil': '🙈', 'hear_no_evil': '🙉', 'speak_no_evil': '🙊', 'guardsman': '💂', 'skull': '💀', 'feet': '🐾', 'lips': '👄', 'kiss': '💋', 'droplet': '💧', 'ear': '👂', 'eyes': '👀', 'nose': '👃', 'tongue': '👅', 'love_letter': '💌', 'bust_in_silhouette': '👤', 'busts_in_silhouette': '👥', 'speech_balloon': '💬', 'thought_balloon': '💭', 'sunny': '☀️', 'umbrella': '☔', 'cloud': '☁️', 'snowflake': '❄️', 'snowman': '⛄', 'zap': '⚡', 'cyclone': '🌀', 'foggy': '🌁', 'ocean': '🌊', 'cat': '🐱', 'dog': '🐶', 'mouse': '🐭', 'hamster': '🐹', 'rabbit': '🐰', 'wolf': '🐺', 'frog': '🐸', 'tiger': '🐯', 'koala': '🐨', 'bear': '🐻', 'pig': '🐷', 'pig_nose': '🐽', 'cow': '🐄', 'boar': '🐗', 'monkey_face': '🐵', 'monkey': '🐒', 'horse': '🐴', 'racehorse': '🐎', 'camel': '🐫', 'sheep': '🐑', 'elephant': '🐘', 'panda_face': '🐼', 'snake': '🐍', 'bird': '🐦', 'baby_chick': '🐤', 'hatched_chick': '🐥', 'hatching_chick': '🐣', 'chicken': '🐔', 'penguin': '🐧', 'turtle': '🐢', 'bug': '🐛', 'honeybee': '🐝', 'ant': '🐜', 'beetle': '🐞', 'snail': '🐌', 'octopus': '🐙', 'tropical_fish': '🐠', 'fish': '🐟', 'whale': '🐳', 'whale2': '🐋', 'dolphin': '🐬', 'cow2': '🐮', 'ram': '🐏', 'rat': '🐀', 'water_buffalo': '🐃', 'tiger2': '🐅', 'rabbit2': '🐇', 'dragon': '🐉', 'goat': '🐐', 'rooster': '🐓', 'dog2': '🐕', 'pig2': '🐖', 'mouse2': '🐁', 'ox': '🐂', 'dragon_face': '🐲', 'blowfish': '🐡', 'crocodile': '🐊', 'dromedary_camel': '🐪', 'leopard': '🐆', 'cat2': '🐈', 'poodle': '🐩', 'paw_prints': '🐾', 'bouquet': '💐', 'cherry_blossom': '🌸', 'tulip': '🌷', 'four_leaf_clover': '🍀', 'rose': '🌹', 'sunflower': '🌻', 'hibiscus': '🌺', 'maple_leaf': '🍁', 'leaves': '🍃', 'fallen_leaf': '🍂', 'herb': '🌿', 'mushroom': '🍄', 'cactus': '🌵', 'palm_tree': '🌴', 'evergreen_tree': '🌲', 'deciduous_tree': '🌳', 'chestnut': '🌰', 'seedling': '🌱', 'blossom': '🌼', 'ear_of_rice': '🌾', 'shell': '🐚', 'globe_with_meridians': '🌐', 'sun_with_face': '🌞', 'full_moon_with_face': '🌝', 'new_moon_with_face': '🌚', 'new_moon': '🌑', 'waxing_crescent_moon': '🌒', 'first_quarter_moon': '🌓', 'waxing_gibbous_moon': '🌔', 'full_moon': '🌕', 'waning_gibbous_moon': '🌖', 'last_quarter_moon': '🌗', 'waning_crescent_moon': '🌘', 'last_quarter_moon_with_face': '🌜', 'first_quarter_moon_with_face': '🌛', 'moon': '🌙', 'earth_africa': '🌍', 'earth_americas': '🌎', 'earth_asia': '🌏', 'volcano': '🌋', 'milky_way': '🌌', 'partly_sunny': '⛅', 'octocat': '🐙', 'squirrel': '🐿️', 'bamboo': '🎍', 'gift_heart': '💝', 'dolls': '🎎', 'school_satchel': '🎒', 'mortar_board': '🎓', 'flags': '🎏', 'fireworks': '🎆', 'sparkler': '🎇', 'wind_chime': '🎐', 'rice_scene': '🎑', 'jack_o_lantern': '🎃', 'ghost': '👻', 'santa': '🎅', 'christmas_tree': '🎄', 'gift': '🎁', 'bell': '🔔', 'no_bell': '🔕', 'tanabata_tree': '🎋', 'tada': '🎉', 'confetti_ball': '🎊', 'balloon': '🎈', 'crystal_ball': '🔮', 'cd': '💿', 'dvd': '📀', 'floppy_disk': '💾', 'camera': '📷', 'video_camera': '📹', 'movie_camera': '🎥', 'computer': '💻', 'tv': '📺', 'iphone': '📱', 'phone': '☎️', 'telephone': '☎️', 'telephone_receiver': '📞', 'pager': '📟', 'fax': '📠', 'minidisc': '💽', 'vhs': '📼', 'sound': '🔉', 'speaker': '🔈', 'mute': '🔇', 'loudspeaker': '📢', 'mega': '📣', 'hourglass': '⌛', 'hourglass_flowing_sand': '⏳', 'alarm_clock': '⏰', 'watch': '⌚', 'radio': '📻', 'satellite': '📡', 'loop': '➿', 'mag': '🔍', 'mag_right': '🔎', 'unlock': '🔓', 'lock': '🔒', 'lock_with_ink_pen': '🔏', 'closed_lock_with_key': '🔐', 'key': '🔑', 'bulb': '💡', 'flashlight': '🔦', 'high_brightness': '🔆', 'low_brightness': '🔅', 'electric_plug': '🔌', 'battery': '🔋', 'calling': '📲', 'email': '📧', 'mailbox': '📫', 'postbox': '📮', 'bath': '🛀', 'bathtub': '🛁', 'shower': '🚿', 'toilet': '🚽', 'wrench': '🔧', 'nut_and_bolt': '🔩', 'hammer': '🔨', 'seat': '💺', 'moneybag': '💰', 'yen': '💴', 'dollar': '💵', 'pound': '💷', 'euro': '💶', 'credit_card': '💳', 'money_with_wings': '💸', 'e-mail': '📧', 'inbox_tray': '📥', 'outbox_tray': '📦', 'envelope': '✉️', 'incoming_envelope': '📨', 'postal_horn': '📯', 'mailbox_closed': '📪', 'mailbox_with_mail': '📬', 'mailbox_with_no_mail': '📭', 'door': '🚪', 'smoking': '🚬', 'bomb': '💣', 'gun': '🔫', 'hocho': '🔪', 'pill': '💊', 'syringe': '💉', 'page_facing_up': '📄', 'page_with_curl': '📃', 'bookmark_tabs': '📑', 'bar_chart': '📊', 'chart_with_upwards_trend': '📈', 'chart_with_downwards_trend': '📉', 'scroll': '📜', 'clipboard': '📋', 'calendar': '📆', 'date': '📅', 'card_index': '📇', 'file_folder': '📁', 'open_file_folder': '📂', 'scissors': '✂️', 'pushpin': '📌', 'paperclip': '📎', 'black_nib': '✒️', 'pencil2': '✏️', 'straight_ruler': '📏', 'triangular_ruler': '📐', 'closed_book': '📕', 'green_book': '📗', 'blue_book': '📘', 'orange_book': '📙', 'notebook': '📓', 'notebook_with_decorative_cover': '📔', 'ledger': '📒', 'books': '📚', 'bookmark': '🔖', 'name_badge': '📛', 'microscope': '🔬', 'telescope': '🔭', 'newspaper': '📰', 'football': '🏈', 'basketball': '🏀', 'soccer': '⚽', 'baseball': '⚾', 'tennis': '🎾', '8ball': '🎱', 'rugby_football': '🏉', 'bowling': '🎳', 'golf': '⛳', 'mountain_bicyclist': '🚵', 'bicyclist': '🚴', 'horse_racing': '🏇', 'snowboarder': '🏂', 'swimmer': '🏊', 'surfer': '🏄', 'ski': '⛷️', 'spades': '♠️', 'hearts': '♥️', 'clubs': '♣️', 'diamonds': '♦️', 'gem': '💎', 'ring': '💍', 'trophy': '🏆', 'musical_score': '🎼', 'musical_keyboard': '🎹', 'violin': '🎻', 'space_invader': '👾', 'video_game': '🎮', 'black_joker': '🃏', 'flower_playing_cards': '🎴', 'game_die': '🎲', 'dart': '🎯', 'mahjong': '🀄', 'clapper': '🎬', 'memo': '📝', 'pencil': '📝', 'book': '📖', 'art': '🎨', 'microphone': '🎤', 'headphones': '🎧', 'trumpet': '🎺', 'saxophone': '🎷', 'guitar': '🎸', 'shoe': '👞', 'sandal': '👡', 'high_heel': '👠', 'lipstick': '💄', 'boot': '👢', 'shirt': '👔', 'tshirt': '👕', 'necktie': '👔', 'womans_clothes': '👚', 'dress': '👗', 'running_shirt_with_sash': '🎽', 'jeans': '👖', 'kimono': '👘', 'bikini': '👙', 'ribbon': '🎀', 'tophat': '🎩', 'crown': '👑', 'womans_hat': '👒', 'mans_shoe': '👞', 'closed_umbrella': '🌂', 'briefcase': '💼', 'handbag': '👜', 'pouch': '👝', 'purse': '👛', 'eyeglasses': '👓', 'fishing_pole_and_fish': '🎣', 'coffee': '☕', 'tea': '🍵', 'sake': '🍶', 'baby_bottle': '🍼', 'beer': '🍺', 'beers': '🍻', 'cocktail': '🍸', 'tropical_drink': '🍹', 'wine_glass': '🍷', 'fork_and_knife': '🍴', 'pizza': '🍕', 'hamburger': '🍔', 'fries': '🍟', 'poultry_leg': '🍗', 'meat_on_bone': '🍖', 'spaghetti': '🍝', 'curry': '🍛', 'fried_shrimp': '🍤', 'bento': '🍱', 'sushi': '🍣', 'fish_cake': '🍥', 'rice_ball': '🍙', 'rice_cracker': '🍘', 'rice': '🍚', 'ramen': '🍜', 'stew': '🍲', 'oden': '🍢', 'dango': '🍡', 'egg': '🥚', 'bread': '🍞', 'doughnut': '🍩', 'custard': '🍮', 'icecream': '🍦', 'ice_cream': '🍨', 'shaved_ice': '🍧', 'birthday': '🎂', 'cake': '🎂', 'cookie': '🍪', 'chocolate_bar': '🍫', 'candy': '🍬', 'lollipop': '🍭', 'honey_pot': '🍯', 'apple': '🍎', 'green_apple': '🍏', 'tangerine': '🍊', 'lemon': '🍋', 'cherries': '🍒', 'grapes': '🍇', 'watermelon': '🍉', 'strawberry': '🍓', 'peach': '🍑', 'melon': '🍈', 'banana': '🍌', 'pear': '🍐', 'pineapple': '🍍', 'sweet_potato': '🍠', 'eggplant': '🍆', 'tomato': '🍅', 'corn': '🌽', 'house': '🏠', 'house_with_garden': '🏡', 'school': '🏫', 'office': '🏢', 'post_office': '🏣', 'hospital': '🏥', 'bank': '🏦', 'convenience_store': '🏪', 'love_hotel': '🏩', 'hotel': '🏨', 'wedding': '💒', 'church': '⛪', 'department_store': '🏬', 'european_post_office': '🏤', 'city_sunrise': '🌇', 'city_sunset': '🌆', 'japanese_castle': '🏯', 'european_castle': '🏰', 'tent': '⛺', 'factory': '🏭', 'tokyo_tower': '🗼', 'japan': '🗾', 'mount_fuji': '🗻', 'sunrise_over_mountains': '🌄', 'sunrise': '🌅', 'stars': '⭐', 'statue_of_liberty': '🗽', 'bridge_at_night': '🌉', 'carousel_horse': '🎠', 'rainbow': '🌈', 'ferris_wheel': '🎡', 'fountain': '⛲', 'roller_coaster': '🎢', 'ship': '🚢', 'speedboat': '🚤', 'boat': '⛵', 'sailboat': '⛵', 'rowboat': '🚣', 'anchor': '⚓', 'rocket': '🚀', 'airplane': '✈️', 'helicopter': '🚁', 'steam_locomotive': '🚂', 'tram': '🚊', 'mountain_railway': '🚞', 'bike': '🚲', 'aerial_tramway': '🚡', 'suspension_railway': '🚟', 'mountain_cableway': '🚠', 'tractor': '🚜', 'blue_car': '🚙', 'oncoming_automobile': '🚘', 'car': '🚗', 'red_car': '🚗', 'taxi': '🚕', 'oncoming_taxi': '🚖', 'articulated_lorry': '🚛', 'bus': '🚌', 'oncoming_bus': '🚍', 'rotating_light': '🚨', 'police_car': '🚓', 'oncoming_police_car': '🚔', 'fire_engine': '🚒', 'ambulance': '🚑', 'minibus': '🚐', 'truck': '🚚', 'train': '🚆', 'station': '🚉', 'train2': '🚇', 'bullettrain_front': '🚅', 'bullettrain_side': '🚄', 'light_rail': '🚈', 'monorail': '🚝', 'railway_car': '🚃', 'trolleybus': '🚎', 'ticket': '🎫', 'fuelpump': '⛽', 'vertical_traffic_light': '🚦', 'traffic_light': '🚥', 'warning': '⚠️', 'construction': '🚧', 'beginner': '🔰', 'atm': '🏧', 'slot_machine': '🎰', 'busstop': '🚏', 'barber': '💈', 'hotsprings': '♨️', 'checkered_flag': '🏁', 'crossed_flags': '🎌', 'izakaya_lantern': '🏮', 'moyai': '🗿', 'circus_tent': '🎪', 'performing_arts': '🎭', 'round_pushpin': '📍', 'triangular_flag_on_post': '🚩', 'jp': '🇯🇵', 'kr': '🇰🇷', 'cn': '🇨🇳', 'us': '🇺🇸', 'fr': '🇫🇷', 'es': '🇪🇸', 'it': '🇮🇹', 'ru': '🇷🇺', 'gb': '🇬🇧', 'uk': '🇬🇧', 'de': '🇩🇪', 'one': '1️⃣', 'two': '2️⃣', 'three': '3️⃣', 'four': '4️⃣', 'five': '5️⃣', 'six': '6️⃣', 'seven': '7️⃣', 'eight': '8️⃣', 'nine': '9️⃣', 'keycap_ten': '🔟', '1234': '🔢', 'zero': '0️⃣', 'hash': '#️⃣', 'symbols': '🔣', 'arrow_backward': '◀️', 'arrow_down': '⬇️', 'arrow_forward': '▶️', 'arrow_left': '⬅️', 'capital_abcd': '🔠', 'abcd': '🔡', 'abc': '🔤', 'arrow_lower_left': '↙️', 'arrow_lower_right': '↘️', 'arrow_right': '➡️', 'arrow_up': '⬆️', 'arrow_upper_left': '↖️', 'arrow_upper_right': '↗️', 'arrow_double_down': '⬇️', 'arrow_double_up': '⬆️', 'arrow_down_small': '🔽', 'arrow_heading_down': '⬇️', 'arrow_heading_up': '⬆️', 'leftwards_arrow_with_hook': '↩️', 'arrow_right_hook': '↪️', 'left_right_arrow': '↔️', 'arrow_up_down': '↕️', 'arrow_upper_left': '↖️', 'arrow_upper_right': '↗️', 'arrow_lower_right': '↘️', 'arrow_lower_left': '↙️'
};
function convertEmojiShortcodes(text) {
  return text.replace(/:([a-z0-9_+\-]+):/g, (match, code) => {
    return emojiMap[code] || match;
  });
}
const markdownParser = new marked.Marked(markedHighlight.markedHighlight({
  langPrefix: 'language-',
  highlight(code, language) {
    const name = language.toLowerCase();
    return syntaxHighlighter.refractor.registered(name)
      ? syntaxHighlighter.toHtml(syntaxHighlighter.refractor.highlight(code, name))
      : code;
  }
}));
const markdownAlerts = {
  NOTE: { label: 'Note', icon: 'info', path: 'M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z' },
  TIP: { label: 'Tip', icon: 'light-bulb', path: 'M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z' },
  IMPORTANT: { label: 'Important', icon: 'report', path: 'M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z' },
  WARNING: { label: 'Warning', icon: 'alert', path: 'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z' },
  CAUTION: { label: 'Caution', icon: 'stop', path: 'M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z' }
};
const REF_ACTIONS = new Set(['files', 'archive', 'tree', 'search', 'commits']);
function snapshotUrl(repo, action, params = {}) {
  const query = new URLSearchParams(params);
  if (repo.version) query.set('version', repo.version);
  if (repo === state.repo && state.ref && REF_ACTIONS.has(action) && !query.has('ref')) query.set('ref', state.ref);
  return `${base(repo)}/${action}${query.size ? `?${query}` : ''}`;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); }
  catch {
    const where = new URL(url, location.href).pathname;
    throw Object.assign(new Error(response.ok
      ? `The server sent something other than data for ${where}.`
      : `The server answered ${response.status}${response.statusText ? ` ${response.statusText}` : ''} for ${where}. If a proxy (Nginx, Cloudflare, Traefik…) sits in front of raxcache, check that it passes this address through.`), { status: response.status });
  }
  if (!response.ok) throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), { status: response.status, data });
  return data;
}

async function send(url, method, body) {
  return request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
}

function notice(message, kind = '') {
  const element = $('#notice');
  element.textContent = message;
  element.className = `notice ${kind}`;
  element.hidden = !message;
}

function markdownBase(filePath) {
  return `https://repo-cache.invalid/${filePath.split('/').map(encodeURIComponent).join('/')}`;
}

function readmeImage(repo, src, alt, width, filePath = '') {
  if (!src || src.includes('\\')) return null;
  let url, file;
  try {
    url = new URL(src, markdownBase(filePath));
    if (/^https:\/\//i.test(src) && url.protocol === 'https:' && !url.username && !url.password) {
      file = url.href;
    } else {
      if (!repo || url.origin !== 'https://repo-cache.invalid' || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return null;
      file = decodeURIComponent(url.pathname.slice(1));
      if (!/\.(?:png|jpe?g|gif|webp|avif)$/i.test(file)) return null;
      file = snapshotUrl(repo, 'files', { path: file, image: '1' });
    }
  } catch { return null; }
  const dimension = /^\d{1,4}$/.test(width || '') && Number(width) > 0 ? ` width="${Math.min(Number(width), 1000)}"` : '';
  return `<img src="${escapeHtml(file)}" alt="${escapeHtml(alt || '')}"${dimension} loading="lazy" referrerpolicy="no-referrer">`;
}

function markdownLink(repo, target, filePath) {
  let url;
  try { url = new URL(target, markdownBase(filePath)); } catch { return null; }
  if (/^https?:\/\//i.test(target) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
    return { href: url.href, external: true };
  }
  if (/^mailto:/i.test(target) && url.protocol === 'mailto:') return { href: url.href, external: false };
  if (/^#wiki:[^\s]+$/.test(target)) return { href: '#', wiki: decodeURIComponent(target.slice(6)) };
  if (!repo || target.includes('\\') || target.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(target) || url.origin !== 'https://repo-cache.invalid' || url.search) return null;
  let file;
  try { file = decodeURIComponent(url.pathname.slice(1)); } catch { return null; }
  if (!file || file.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\') || part.includes(':'))) return null;
  const query = new URLSearchParams({ file });
  if (repo.version) query.set('version', repo.version);
  return { href: `/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}?${query}${url.hash}`, cached: true };
}

function markdown(text, repo, filePath = '') {
  const template = document.createElement('template');
  const sanitized = DOMPurify.sanitize(markdownParser.parse(text, { gfm: true }), {
    ALLOWED_TAGS: ['a', 'abbr', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul', 'var'],
    ALLOWED_ATTR: ['align', 'alt', 'checked', 'class', 'disabled', 'href', 'open', 'src', 'start', 'title', 'type', 'width'],
    ALLOW_DATA_ATTR: false
  });
  template.innerHTML = sanitized;
  const content = template.content;
  const textNodes = content.ownerDocument.createTreeWalker(content, 4);
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode;
    if (!node.parentElement || !node.parentElement.closest('code, pre')) node.nodeValue = convertEmojiShortcodes(node.nodeValue);
  }
  const headings = new Map();
  for (const quote of content.querySelectorAll('blockquote')) {
    const paragraph = quote.querySelector('p');
    const marker = paragraph && paragraph.firstChild;
    if (!marker || marker.nodeType !== 3) continue;
    const match = marker.textContent.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)/i);
    if (!match) continue;
    marker.textContent = marker.textContent.slice(match[0].length);
    if (!paragraph.textContent.trim() && !paragraph.children.length) paragraph.remove();
    const alert = markdownAlerts[match[1].toUpperCase()];
    quote.classList.add('markdown-alert', `markdown-alert-${match[1].toLowerCase()}`);
    const title = document.createElement('div');
    title.className = 'markdown-alert-title';
    const icon = content.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', `markdown-alert-icon octicon octicon-${alert.icon}`);
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('width', '16');
    icon.setAttribute('height', '16');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const path = content.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', alert.path);
    icon.append(path);
    const label = document.createElement('span');
    label.className = 'markdown-alert-label';
    label.textContent = alert.label;
    title.append(icon, label);
    quote.insertBefore(title, quote.firstChild);
  }
  for (const image of content.querySelectorAll('img')) {
    const rendered = readmeImage(repo, image.getAttribute('src'), image.getAttribute('alt'), image.getAttribute('width'), filePath);
    if (image.parentElement && image.parentElement.tagName === 'P' && image.parentElement.getAttribute('align') === 'center') {
      image.parentElement.classList.add('readme-image-center');
    }
    if (rendered) {
      const replacement = document.createElement('template');
      replacement.innerHTML = rendered;
      image.replaceWith(replacement.content);
    } else image.replaceWith(document.createTextNode(image.getAttribute('alt') || ''));
  }
  for (const link of content.querySelectorAll('a')) {
    const target = link.getAttribute('href');
    const resolved = target && markdownLink(repo, target, filePath);
    if (!resolved) { link.replaceWith(...link.childNodes); continue; }
    link.setAttribute('href', resolved.href);
    if (resolved.cached) link.classList.add('cached-file-link');
    if (resolved.wiki) { link.classList.add('wiki-ref'); link.setAttribute('title', resolved.wiki); }
    if (resolved.external) { link.setAttribute('target', '_blank'); link.setAttribute('rel', 'noopener noreferrer'); }
  }
  for (const input of content.querySelectorAll('input')) {
    if (input.getAttribute('type') !== 'checkbox') input.remove();
    else input.disabled = true;
  }
  for (const heading of content.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const slug = heading.textContent.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/ /g, '-');
    let id = slug, suffix = 0;
    while (headings.has(id)) id = `${slug}-${++suffix}`;
    headings.set(id, true);
    const level = Math.min(Number(heading.tagName.slice(1)) + 1, 6);
    const replacement = document.createElement(`h${level}`);
    replacement.id = `md-${id}`;
    replacement.append(...heading.childNodes);
    heading.replaceWith(replacement);
  }
  for (const cell of content.querySelectorAll('th,td')) {
    const alignment = cell.getAttribute('align');
    if (['left', 'center', 'right'].includes(alignment)) cell.classList.add(`align-${alignment}`);
    cell.removeAttribute('align');
  }
  for (const table of content.querySelectorAll('table')) {
    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table';
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
  
  return template.innerHTML || '<p class="muted">No content provided.</p>';
}

function renderList() {
  const search = state.search.trim().toLocaleLowerCase();
  const languages = [...new Set(state.repos.map(repo => repo.language).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const languageSelect = $('#filter-language');
  if (languageSelect && languageSelect.options) {
    languageSelect.innerHTML = `<option value="">All languages</option>${languages.map(language => `<option value="${escapeHtml(language)}">${escapeHtml(language)}</option>`).join('')}`;
    languageSelect.value = languages.includes(state.language) ? state.language : '';
    $('#filter-status').value = state.status;
  }
  const statusMatch = repo => !state.status || (state.status === 'removed' ? Boolean(repo.removed) : state.status === 'available' ? !repo.removed
    : state.status === 'releases' ? repo.releases?.length > 0 : state.status === 'wiki' ? Boolean(repo.wiki) : state.status === 'issues' ? Boolean(repo.issues) : true);
  const matches = state.repos.filter(repo => [repo.owner, repo.repo, repo.fullName, repo.description]
    .some(value => String(value || '').toLocaleLowerCase().includes(search)) && (!state.language || repo.language === state.language) && statusMatch(repo));
  const name = repo => repo.fullName || `${repo.owner}/${repo.repo}`;
  const compare = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const byName = (a, b) => compare(a.repo, b.repo) || compare(a.owner, b.owner);
  const metric = repo => {
    if (state.sort === 'stars') return Number.isFinite(repo.stars) && repo.stars >= 0 ? repo.stars : null;
    const time = Date.parse(repo.githubUpdatedAt);
    return Number.isFinite(time) ? time : null;
  };
  matches.sort((a, b) => {
    if (state.sort === 'name') return byName(a, b);
    const left = metric(a), right = metric(b);
    return left === null ? (right === null ? byName(a, b) : 1) :
      right === null ? -1 : (right - left || byName(a, b));
  });
  const perPage = state.perPage;
  const pages = Math.max(1, Math.ceil(matches.length / perPage));
  const page = Math.min(Math.max(1, state.page || 1), pages);
  const first = (page - 1) * perPage;
  const shown = matches.slice(first, first + perPage);
  const perPageSelect = $('#repo-per-page');
  if (perPageSelect) perPageSelect.value = String(perPage);
  $('#repo-count').textContent = matches.length > perPage
    ? `${first + 1}–${first + shown.length} of ${matches.length} repositories`
    : `${matches.length} ${matches.length === 1 ? 'repository' : 'repositories'}`;
  $('#repo-list').innerHTML = matches.length ? shown.map(repo => `
    <article class="repo-card">
      <h2><a href="/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}">${escapeHtml(name(repo))}</a>${repo.removed ? ' <span class="badge badge-danger">Removed from GitHub</span>' : ''}${repo.visibility && repo.visibility !== 'public' ? ` <span class="badge">${escapeHtml(repo.visibility)}</span>` : ''}</h2>
      <p>${escapeHtml(repo.description || 'No description provided.')}</p>
      <div class="repo-card-meta">
        ${repo.language ? `<span><i class="language-dot" data-lang="${escapeHtml(repo.language)}"></i> ${escapeHtml(repo.language)}</span>` : ''}
        <span>☆ <strong>${Number.isFinite(repo.stars) ? Number(repo.stars).toLocaleString() : 'Unknown'}</strong> stars</span>
        <span>GitHub updated: ${Number.isFinite(Date.parse(repo.githubUpdatedAt)) ? escapeHtml(date(repo.githubUpdatedAt)) : 'Unknown'}</span>
      </div>
    </article>`).join('') + pager(page, pages) : `<p class="results-empty">${state.repos.length ? 'No repositories match your search and filters.' : 'The shared archive is empty. Add a repository from the home page.'}</p>`;
}

const PER_PAGE_CHOICES = [10, 20, 30, 40, 50];
function storedPerPage() {
  try { const value = Number(localStorage.getItem('raxcache-per-page')); return PER_PAGE_CHOICES.includes(value) ? value : 20; }
  catch { return 20; }
}

// Page links under the explore list: previous/next plus the first, last and nearby pages.
function pager(page, pages) {
  if (pages <= 1) return '';
  const numbers = [...new Set([1, page - 1, page, page + 1, pages].filter(n => n >= 1 && n <= pages))].sort((a, b) => a - b);
  const items = [];
  numbers.forEach((n, index) => {
    if (index && n - numbers[index - 1] > 1) items.push('<span class="pager-gap" aria-hidden="true">…</span>');
    items.push(n === page
      ? `<span class="pager-page current" aria-current="page">${n}</span>`
      : `<a class="pager-page" href="${escapeHtml(exploreUrl({ page: n }))}" data-page="${n}" aria-label="Page ${n}">${n}</a>`);
  });
  const step = (n, label, className) => n >= 1 && n <= pages
    ? `<a class="pager-step ${className}" href="${escapeHtml(exploreUrl({ page: n }))}" data-page="${n}">${label}</a>`
    : `<span class="pager-step ${className} disabled" aria-disabled="true">${label}</span>`;
  return `<nav class="pager" aria-label="Pages">${step(page - 1, '‹ Previous', 'prev')}<div class="pager-pages">${items.join('')}</div>${step(page + 1, 'Next ›', 'next')}</nav>`;
}

function renderMode() {
  const code = state.mode === 'code';
  document.querySelectorAll('.mode-switch .mode').forEach(button => {
    const active = button.dataset.mode === state.mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $('#repo-filters').hidden = code;
  $('#code-search-form').hidden = !code;
  $('#repo-list').hidden = code;
  $('#code-results').hidden = !code;
  if (!code) return;
  $('#code-search-input').value = state.codeQuery;
  $('#results-note').textContent = 'Searches the latest snapshot of each repository';
  if (state.codeQuery) runCodeSearch(state.codeQuery).catch(showError);
  else { $('#repo-count').textContent = ''; $('#code-results').innerHTML = '<p class="results-empty">Search for a word, name or snippet to find it in every archived repository.</p>'; }
}

async function runCodeSearch(query) {
  const results = $('#code-results');
  $('#repo-count').textContent = 'Searching…';
  results.innerHTML = '<div class="loading-line"></div>';
  const data = await request(`/api/search?${new URLSearchParams({ q: query })}`);
  if (state.mode !== 'code' || state.codeQuery !== query) return;
  $('#repo-count').textContent = `${data.total}${data.truncated ? '+' : ''} ${data.total === 1 ? 'match' : 'matches'} in ${data.groups.length} ${data.groups.length === 1 ? 'repository' : 'repositories'}`;
  const lower = query.toLowerCase();
  const mark = text => {
    const index = text.toLowerCase().indexOf(lower);
    return index === -1 ? escapeHtml(text) : `${escapeHtml(text.slice(0, index))}<mark>${escapeHtml(text.slice(index, index + query.length))}</mark>${escapeHtml(text.slice(index + query.length))}`;
  };
  results.innerHTML = data.groups.length ? data.groups.map(group => {
    const files = new Map();
    for (const item of group.results) { if (!files.has(item.path)) files.set(item.path, []); files.get(item.path).push(item); }
    return `<section class="code-group"><h3><a class="cached-file-link" href="/repo/${encodeURIComponent(group.owner)}/${encodeURIComponent(group.repo)}">${escapeHtml(group.fullName)}</a></h3>
      ${[...files].map(([file, items]) => `<div class="search-file"><a class="search-file-name cached-file-link" href="/repo/${encodeURIComponent(group.owner)}/${encodeURIComponent(group.repo)}?file=${encodeURIComponent(file)}">${escapeHtml(file)}</a>${items.map(item => `<a class="search-line cached-file-link" href="/repo/${encodeURIComponent(group.owner)}/${encodeURIComponent(group.repo)}?file=${encodeURIComponent(file)}#L${item.line}"><span class="line-number">${item.line}</span><code>${mark(item.text)}</code></a>`).join('')}</div>`).join('')}
    </section>`;
  }).join('') + (data.truncated ? '<p class="panel-note">Showing the first results. Make the search more specific to see others.</p>' : '')
    : '<p class="results-empty">No matches in the archive.</p>';
}

async function loadRepos() {
  state.repos = await request('/api/repos');
  renderList();
  if (!$('#home-view').hidden) renderHome().catch(() => {});
}

// ---------------------------------------------------------------------------
// Home page: numbers, recent snapshots, activity and repositories saved from deletion
// ---------------------------------------------------------------------------

let homeData = null;
let homeLoadedAt = 0;

function timeAgo(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  const seconds = Math.round((time - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return 'just now';
}

function repoLink(fullName) {
  const [owner, repo] = fullName.split('/');
  return `/repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function activityLine(event) {
  const link = `<a href="${repoLink(event.repo)}">${escapeHtml(event.repo)}</a>`;
  switch (event.type) {
    case 'snapshot': return event.isNew ? ['new', `${link} was added to the archive`] : ['snapshot', `New snapshot of ${link}`];
    case 'removed': return ['removed', `${link} disappeared from GitHub`];
    case 'restored': return ['restored', `${link} is back on GitHub`];
    case 'renamed': return ['renamed', `${link} moved to ${escapeHtml(event.renamedTo || 'a new name')}`];
    default: return ['snapshot', link];
  }
}

async function renderHome() {
  const recent = $('#home-recent');
  if (!recent || !Array.isArray(state.repos)) return;
  const repos = state.repos;
  const name = repo => repo.fullName || `${repo.owner}/${repo.repo}`;
  $('#random-repo').hidden = repos.length < 2;
  $('#home-grid').hidden = !repos.length;

  const newest = [...repos].sort((a, b) => String(b.cachedAt).localeCompare(String(a.cachedAt))).slice(0, 6);
  recent.innerHTML = newest.map(repo => `<a class="recent-card" href="/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}">
      <strong>${escapeHtml(name(repo))}</strong>
      <span class="recent-description">${escapeHtml(repo.description || 'No description provided.')}</span>
      <span class="recent-meta">${repo.language ? `<span><i class="language-dot" data-lang="${escapeHtml(repo.language)}"></i>${escapeHtml(repo.language)}</span>` : ''}${Number.isFinite(repo.stars) ? `<span>☆ ${Number(repo.stars).toLocaleString()}</span>` : ''}<span>${escapeHtml(timeAgo(repo.cachedAt))}</span></span>
    </a>`).join('');

  const counts = new Map();
  for (const repo of repos) if (repo.language) counts.set(repo.language, (counts.get(repo.language) || 0) + 1);
  const languages = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  $('#home-languages').innerHTML = languages.length > 1 ? languages.map(([language, count]) =>
    `<a class="language-chip" href="/explore?lang=${encodeURIComponent(language)}">${escapeHtml(language)} <span>${count}</span></a>`).join('') : '';

  const saved = repos.filter(repo => repo.removed)
    .sort((a, b) => String(b.removed.detectedAt || '').localeCompare(String(a.removed.detectedAt || ''))).slice(0, 4);
  $('#home-saved').hidden = !saved.length;
  $('#home-saved-list').innerHTML = saved.map(repo => `<a class="saved-card" href="/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}">
      <strong>${escapeHtml(name(repo))}</strong>
      <span>${repo.removed.detectedAt ? `Gone since ${escapeHtml(date(repo.removed.detectedAt))}` : 'Gone from GitHub'}</span>
    </a>`).join('');

  if (!homeData || Date.now() - homeLoadedAt > 30 * 1000) {
    try { homeData = await request('/api/home'); homeLoadedAt = Date.now(); }
    catch { return; }
  }
  const { activity } = homeData;
  $('#home-activity').innerHTML = activity.length ? activity.map(event => {
    const [kind, text] = activityLine(event);
    return `<li class="activity-item activity-${kind}"><span class="activity-dot" aria-hidden="true"></span><span class="activity-text">${text}</span><time datetime="${escapeHtml(event.at)}" title="${escapeHtml(dateTime(event.at))}">${escapeHtml(timeAgo(event.at))}</time></li>`;
  }).join('') : '<li class="activity-empty muted">New snapshots and changes on GitHub show up here.</li>';
}

// Accepts the usual ways of writing a GitHub repository and returns "owner/repo", or null.
function githubRepoFrom(text) {
  const value = String(text || '').trim();
  const match = value.match(/^(?:git\+)?(?:(?:https?|git|ssh):\/\/)?(?:[^@\/]+@)?(?:www\.)?github\.com[\/:]([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9_.-]+?)(?:\.git)?(?:[\/?#].*)?$/i)
    || value.match(/^([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9_.-]+?)(?:\.git)?$/i);
  if (!match || match[2] === '.' || match[2] === '..') return null;
  return `${match[1]}/${match[2]}`;
}

function updateUrlHint() {
  const hint = $('#url-hint');
  const value = $('#repo-url').value.trim();
  if (!value) { hint.innerHTML = ''; hint.className = 'url-hint'; return; }
  const full = githubRepoFrom(value);
  if (!full) { hint.className = 'url-hint warn'; hint.textContent = 'Paste a link like https://github.com/owner/repository'; return; }
  const existing = state.repos.find(repo => `${repo.owner}/${repo.repo}`.toLowerCase() === full.toLowerCase());
  hint.className = `url-hint ${existing ? 'known' : 'ok'}`;
  hint.innerHTML = existing
    ? `<strong>${escapeHtml(existing.fullName || full)}</strong> is already archived · <a href="${repoLink(`${existing.owner}/${existing.repo}`)}">open it</a> or add it again for a new snapshot`
    : `Will archive <strong>${escapeHtml(full)}</strong> from GitHub`;
}

function exploreUrl({ page = 1 } = {}) {
  const query = new URLSearchParams();
  if (state.search) query.set('q', state.search);
  if (state.sort !== 'updated') query.set('sort', state.sort);
  if (state.language) query.set('lang', state.language);
  if (state.status) query.set('status', state.status);
  if (state.mode === 'code') query.set('mode', 'code');
  if (state.mode === 'code' && state.codeQuery) query.set('code', state.codeQuery);
  if (state.mode !== 'code' && state.perPage !== storedPerPage()) query.set('per', state.perPage);
  if (state.mode !== 'code' && page > 1) query.set('page', page);
  return `/explore${query.size ? `?${query}` : ''}`;
}

function navigate(url, replace = false) {
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  return showRoute();
}

async function showRoute() {
  const pathname = location.pathname;
  const explore = pathname === '/explore';
  const legal = pathname === '/legal';
  const adminPage = Boolean(state.adminPath && pathname === state.adminPath);
  const match = pathname.match(/^\/repo\/([a-z0-9-]+)\/([a-z0-9_.-]+)$/i);
  const query = new URLSearchParams(location.search);
  state.search = explore ? query.get('q') || '' : '';
  state.sort = explore && ['updated', 'name', 'stars'].includes(query.get('sort')) ? query.get('sort') : 'updated';
  state.language = explore ? query.get('lang') || '' : '';
  state.status = explore ? query.get('status') || '' : '';
  state.mode = explore && query.get('mode') === 'code' ? 'code' : 'repos';
  state.codeQuery = explore ? query.get('code') || '' : '';
  state.page = explore ? Math.max(1, Number.parseInt(query.get('page'), 10) || 1) : 1;
  state.perPage = explore && PER_PAGE_CHOICES.includes(Number(query.get('per'))) ? Number(query.get('per')) : storedPerPage();
  $('#repo-search').value = state.search;
  $('#repo-sort').value = state.sort;
  $('#home-view').hidden = explore || legal || adminPage || Boolean(match);
  if (!$('#home-view').hidden) renderHome().catch(() => {});
  $('#explore-view').hidden = !explore;
  $('#legal-view').hidden = !legal;
  $('#admin-view').hidden = !adminPage;
  $('#workspace').hidden = !match;
  document.querySelectorAll('[data-nav]').forEach(link => {
    if ((explore && link.dataset.nav === 'explore') || (pathname === '/' && link.dataset.nav === 'home')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  notice('');
  document.title = explore ? 'Explore repositories — Raxcache' : legal ? 'Legal notice and removal requests — Raxcache' : adminPage ? 'Admin — Raxcache' : 'Raxcache — PUBLIC REPO ARCHIVE';
  if (explore) {
    state.repo = null;
    renderList();
    renderMode();
  } else if (adminPage) {
    state.repo = null;
    await renderAdmin();
  } else if (match) {
    const route = location.pathname + location.search + location.hash;
    let repo = state.repos.find(item => item.owner.toLowerCase() === match[1].toLowerCase() && item.repo.toLowerCase() === match[2].toLowerCase());
    if (repo) {
      const version = query.get('version');
      if (version && version !== repo.id) repo = { ...await request(`${base(repo)}?version=${encodeURIComponent(version)}`), version };
      if (location.pathname + location.search + location.hash !== route) return;
      await openRepo(repo);
      document.title = `${repo.fullName || `${repo.owner}/${repo.repo}`} — Raxcache archive`;
      if (state.repo !== repo || location.pathname + location.search + location.hash !== route) return;
      if (query.get('ref')) state.ref = query.get('ref');
      if (query.has('file')) {
        state.filePath = query.get('file');
        selectTab('files', location.hash);
      } else if (query.get('ref')) selectTab('files');
    }
    else {
      state.repo = null;
      $('#workspace').hidden = true;
      $('#home-view').hidden = false;
      let message = 'Repository not found in the archive.';
      try { await request(`/api/repos/${encodeURIComponent(match[1].toLowerCase())}/${encodeURIComponent(match[2].toLowerCase())}`); }
      catch (error) {
        if (error.status === 451) message = `This repository was removed from the archive following a takedown request${error.data?.takedown?.at ? ` on ${date(error.data.takedown.at)}` : ''}.`;
      }
      notice(message, 'error');
    }
  } else {
    state.repo = null;
  }
}

function selectTab(tab, fragment = '') {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach(button => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  const panelName = tab === 'pulls' ? 'issues' : tab;
  for (const name of ['overview', 'files', 'commits', 'releases', 'compare', 'wiki', 'issues']) $(`#panel-${name}`).hidden = name !== panelName;
  if (tab === 'files') showFiles(state.filePath, fragment).catch(showError);
  if (tab === 'commits') showCommits(0).catch(showError);
  if (tab === 'compare') showCompare().catch(showError);
  if (tab === 'wiki') showWiki(fragment || '').catch(showError);
  if (tab === 'issues' || tab === 'pulls') showIssues({ type: tab === 'pulls' ? 'pr' : 'issue' }).catch(showError);
}

async function openRepo(repo) {
  state.repo = repo;
  state.filePath = '';
  state.ref = '';
  state.refs = null;
  state.tree = null;
  renderRemovedBanner(repo);
  $('#repo-owner').textContent = repo.owner;
  $('#repo-name').textContent = repo.repo;
  $('#repo-description').textContent = repo.description || 'No description provided.';
  $('#cached-date').textContent = `SAVED ${date(repo.cachedAt).toUpperCase()}`;
  $('#release-count').textContent = repo.releases.length || '';
  document.querySelector('.tab[data-tab="wiki"]').hidden = !repo.wiki;
  for (const name of ['issues', 'pulls']) document.querySelector(`.tab[data-tab="${name}"]`).hidden = !repo.issues;
  updateIssueCounts(null);
  if (repo.issues) {
    request(snapshotUrl(repo, 'issues', { state: 'open', type: 'issue' }))
      .then(data => { if (state.repo === repo && data.available) updateIssueCounts(data.counts); })
      .catch(() => {});
  }
  $('#repo-meta').innerHTML = [
    `<span>⑂ <strong>${escapeHtml(repo.branch)}</strong> default branch</span>`,
    repo.language && `<span><i class="language-dot" data-lang="${escapeHtml(repo.language)}"></i> ${escapeHtml(repo.language)}</span>`,
    `<span>☆ ${Number.isFinite(repo.stars) ? repo.stars.toLocaleString() : 'Unknown'} stars</span>`,
    repo.license && `<span>◇ ${escapeHtml(repo.license)}</span>`,
    `<a href="${escapeHtml(repo.url)}" target="_blank" rel="noopener noreferrer">View on GitHub ↗</a>`
  ].filter(Boolean).join('');
  renderReleases();
  loadSnapshotControls(repo).catch(showError);
  $('#integrity-status').textContent = 'Loading SHA-256 check status…';
  loadIntegrity(repo).catch(error => {
    if (state.repo === repo) {
      $('#integrity-status').classList.add('error-text');
      $('#integrity-status').textContent = `Unable to load SHA-256 check status: ${error.message}`;
    }
  });
  selectTab('overview');
  const panel = $('#panel-overview');
  panel.innerHTML = '<div class="panel-heading"><span>▤ &nbsp; README</span><span>FROM THE DEFAULT BRANCH</span></div><p class="panel-message">Loading README…</p>';
  try {
    const root = await request(snapshotUrl(repo, 'files'));
    if (state.repo !== repo) return;
    const readme = root.entries.find(entry => entry.type === 'file' && /^readme(?:\.(?:md|markdown|txt))?$/i.test(entry.name));
    if (!readme) {
      panel.innerHTML = '<div class="panel-heading"><span>▤ &nbsp; README</span></div><p class="panel-message">No README found in the repository root.</p>';
      return;
    }
    const file = await request(snapshotUrl(repo, 'files', { path: readme.name }));
    if (state.repo !== repo) return;
    panel.innerHTML = `<div class="panel-heading"><span>▤ &nbsp; ${escapeHtml(readme.name)}</span><span>FROM THE DEFAULT BRANCH</span></div>${file.type === 'file' ? `<div class="markdown">${markdown(file.content, repo, readme.name)}</div>` : '<p class="panel-message">This README is too large or cannot be previewed.</p>'}`;
  } catch (error) { if (state.repo === repo) panel.innerHTML = `<p class="panel-message error-text">${escapeHtml(error.message)}</p>`; }
}

async function loadIntegrity(repo) {
  const integrity = await request(snapshotUrl(repo, 'integrity'));
  if (state.repo !== repo) return;
  const element = $('#integrity-status');
  element.classList.toggle('error-text', integrity.state === 'mismatch' || integrity.state === 'error');
  if (integrity.state === 'not_checked') {
    element.textContent = 'SHA-256: not yet checked for this snapshot.';
  } else if (integrity.state === 'verified') {
    const baseline = integrity.baselineAfterCache ? ' · Baseline created after caching' : '';
    element.textContent = `SHA-256: cached files match the local manifest · ${integrity.fileCount} ${integrity.fileCount === 1 ? 'file' : 'files'} · Checked ${dateTime(integrity.checkedAt)}${baseline}`;
  } else if (integrity.state === 'mismatch') {
    element.textContent = `SHA-256 mismatch: ${integrity.mismatches} changed, missing, or added ${integrity.mismatches === 1 ? 'entry' : 'entries'} · Checked ${dateTime(integrity.checkedAt)}`;
  } else {
    element.textContent = `SHA-256 check failed · Last attempted ${dateTime(integrity.checkedAt)}`;
  }
}

async function loadSnapshotControls(repo) {
  const data = await request(`${base(repo)}/versions`);
  if (state.repo !== repo) return;
  const latest = state.repos.find(item => item.owner === repo.owner && item.repo === repo.repo) || repo;
  const options = [{ ...latest, version: '' }, ...data.versions];
  state.versions = options;
  state.status = data.status;
  renderRemovedBanner(repo, data.status);
  $('#snapshot-select').innerHTML = options.map(item =>
    `<option value="${escapeHtml(item.version)}">${item.version ? 'Saved' : 'Latest'} · ${escapeHtml(dateTime(item.cachedAt))}</option>`
  ).join('');
  $('#snapshot-select').value = repo.version && repo.version !== latest.id ? repo.version : '';
  const status = data.status;
  $('#check-status').classList.toggle('error-text', Boolean(status.error));
  $('#check-status').textContent = status.running ? 'Checking GitHub for updates…' :
    status.error ? `Last check failed: ${status.error} Existing snapshots are safe; retrying in about an hour.` :
      `Checks daily while running · Last successful check: ${dateTime(status.lastSuccess)}`;
}

function breadcrumbs(relative) {
  const parts = relative ? relative.split('/') : [];
  return `<button data-path="">${escapeHtml(state.repo.repo)}</button>` + parts.map((part, i) => ` <span>/</span> <button data-path="${escapeHtml(parts.slice(0, i + 1).join('/'))}">${escapeHtml(part)}</button>`).join('');
}

function cloneUrl(repo) {
  return `${location.origin}/git/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}${repo.version ? `/${encodeURIComponent(repo.version)}` : ''}.git`;
}

function codeMenu(repo) {
  const url = cloneUrl(repo);
  return `<div class="code-menu">
    <button type="button" class="code-button" aria-haspopup="true" aria-expanded="false"><span aria-hidden="true">&lt;&gt;</span> Code <span class="caret" aria-hidden="true">▾</span></button>
    <div class="code-popover" role="dialog" aria-label="Clone or download this snapshot" hidden>
      <div class="code-popover-tabs"><span class="active">Local</span></div>
      <div class="code-popover-section">
        <div class="code-popover-title"><span aria-hidden="true">&gt;_</span> Clone</div>
        <div class="code-popover-mode"><span class="active">HTTPS</span></div>
        <div class="clone-field"><input type="text" readonly value="${escapeHtml(url)}" aria-label="Clone URL"><button type="button" class="copy-button" data-copy="${escapeHtml(url)}" title="Copy clone URL" aria-label="Copy clone URL">⧉</button></div>
        <small>Clone this ${repo.version ? 'saved' : 'latest'} snapshot from the archive using Git.</small>
      </div>
      <a class="code-popover-item" href="${escapeHtml(snapshotUrl(repo, 'archive'))}" download><span aria-hidden="true">⇩</span> Download ZIP</a>
    </div>
  </div>`;
}

function renderRemovedBanner(repo, status) {
  const banner = $('#removed-banner');
  const listed = state.repos.find(item => item.owner === repo.owner && item.repo === repo.repo) || {};
  const removed = status ? status.removed : listed.removed;
  const renamedTo = status ? status.renamedTo : listed.renamedTo;
  const parts = [];
  if (removed) parts.push(`<strong>Removed from GitHub</strong> · first detected ${escapeHtml(date(removed.detectedAt))}. ${escapeHtml(removed.message || '')} This archive keeps its snapshots.`);
  if (renamedTo) parts.push(`<strong>Moved on GitHub</strong> to <a href="https://github.com/${escapeHtml(renamedTo)}" target="_blank" rel="noopener noreferrer">${escapeHtml(renamedTo)}</a>.`);
  if (listed.visibility === 'hidden') parts.push('<strong>Hidden</strong> · only admins can see this repository.');
  if (listed.visibility === 'takedown') parts.push('<strong>Taken down</strong> · visitors see a removal notice; only admins can see this repository.');
  banner.innerHTML = parts.join('<br>');
  banner.hidden = !parts.length;
}

function shortRef(ref) {
  if (!ref) return state.repo.branch;
  if (/^[a-f0-9]{40}$/.test(ref)) return ref.slice(0, 7);
  return ref.replace(/^refs\/(heads|tags)\//, '');
}

function refMenu() {
  return `<div class="ref-menu">
    <button type="button" class="ref-button" aria-haspopup="true" aria-expanded="false" title="Switch branch or tag"><span aria-hidden="true">⑂</span> <span class="ref-name">${escapeHtml(shortRef(state.ref))}</span> <span class="caret" aria-hidden="true">▾</span></button>
    <div class="ref-popover" role="dialog" aria-label="Switch branch or tag" hidden><p class="panel-message">Loading branches and tags…</p></div>
  </div>`;
}

async function fillRefMenu(popover) {
  const repo = state.repo;
  if (!state.refs) state.refs = await request(snapshotUrl(repo, 'refs'));
  if (state.repo !== repo) return;
  const { branches, tags } = state.refs;
  const current = state.ref || `refs/heads/${repo.branch}`;
  const item = ref => `<button type="button" class="ref-item${ref.ref === current ? ' active' : ''}" data-ref="${escapeHtml(ref.ref)}">${ref.ref === current ? '✓ ' : ''}${escapeHtml(ref.name)}${ref.name === repo.branch && ref.ref.startsWith('refs/heads/') ? ' <span class="badge">default</span>' : ''}</button>`;
  const extra = branches.length + tags.length <= 1;
  popover.innerHTML = `<div class="ref-section">Branches</div>${branches.map(item).join('') || '<p class="ref-empty">No branches</p>'}
    <div class="ref-section">Tags</div>${tags.map(item).join('') || '<p class="ref-empty">No tags cached</p>'}
    ${/^[a-f0-9]{40}$/.test(state.ref) ? `<div class="ref-section">Commit</div><button type="button" class="ref-item active" data-ref="${escapeHtml(state.ref)}">✓ ${escapeHtml(state.ref.slice(0, 7))}</button>` : ''}
    ${extra ? '<p class="ref-empty">Only the default branch was cached. An admin can enable “other branches and tags” for this repository.</p>' : ''}`;
}

function setRef(ref) {
  const repo = state.repo;
  state.ref = !ref || ref === `refs/heads/${repo.branch}` ? '' : ref;
  state.tree = null;
  state.filePath = '';
  updateFileUrl('', '');
  showFiles('').catch(showError);
}

function snapshotId(repo) {
  return repo.version || repo.id || '';
}

function fileUrl(repo, relative, { pinned = false, hash = '' } = {}) {
  const query = new URLSearchParams();
  if (relative) query.set('file', relative);
  const version = pinned ? snapshotId(repo) : repo.version;
  if (version) query.set('version', version);
  if (state.ref) query.set('ref', state.ref);
  return `/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}${query.size ? `?${query}` : ''}${hash}`;
}

function rawUrl(repo, relative) {
  const query = new URLSearchParams();
  if (repo.version) query.set('version', repo.version);
  if (state.ref) query.set('ref', state.ref);
  return `/raw/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/${relative.split('/').map(encodeURIComponent).join('/')}${query.size ? `?${query}` : ''}`;
}

function updateFileUrl(relative, hash) {
  if (!state.repo || !location.pathname.startsWith('/repo/')) return;
  history.replaceState({}, '', fileUrl(state.repo, relative, { hash }));
}

function fileToolbar(repo, relative, result) {
  const isDirectory = result.type === 'directory';
  const right = isDirectory
    ? `<button type="button" class="tool-button goto-button" title="Go to file (T)">Go to file <kbd>T</kbd></button>
       <form class="code-search" role="search"><input type="search" name="q" placeholder="Search code" aria-label="Search code in this snapshot" minlength="2" maxlength="200"></form>
       ${codeMenu(repo)}`
    : `<a class="tool-button" href="${escapeHtml(rawUrl(repo, relative))}" target="_blank" rel="noopener">Raw</a>
       <button type="button" class="tool-button permalink-button" title="Copy a link that always points to this snapshot">Copy permalink</button>
       <a class="tool-button" href="${escapeHtml(snapshotUrl(repo, 'files', { path: relative, download: '1' }))}">↓ Download</a>`;
  return `<div class="file-toolbar"><div class="toolbar-left">${refMenu()}<div class="breadcrumbs">${breadcrumbs(relative)}</div></div><div class="toolbar-right">${right}</div></div>`;
}

async function loadCommitBar(repo, element) {
  try {
    const data = await request(snapshotUrl(repo, 'commits', { limit: '1' }));
    if (state.repo !== repo || !element.isConnected) return;
    const commit = data.commits[0];
    if (!commit) { element.remove(); return; }
    element.innerHTML = `<span class="commit-author">${escapeHtml(commit.author)}</span> <span class="commit-message">${escapeHtml(commit.message)}</span>
      <span class="commit-meta"><code>${escapeHtml(commit.sha.slice(0, 7))}</code> · ${escapeHtml(date(commit.date))} · <button type="button" class="link-button commits-link">${data.shallow ? 'latest commit only' : `${data.total.toLocaleString()} commits`}</button></span>`;
  } catch { if (element.isConnected) element.remove(); }
}

function entryRow(relative, entry) {
  const target = [relative, entry.name].filter(Boolean).join('/');
  if (entry.type === 'submodule') {
    const href = entry.archived || entry.url;
    const label = `<span class="file-icon submodule-icon" title="Git submodule">⧉</span><span>${escapeHtml(entry.name)} <span class="muted">@ ${escapeHtml((entry.commit || '').slice(0, 7))}</span></span><span class="submodule-note">${entry.archived ? 'archived here' : entry.url ? 'submodule · not cached' : 'submodule'}</span>`;
    if (!href) return `<div class="file-row submodule-row">${label}</div>`;
    return `<a class="file-row submodule-row${entry.archived ? ' cached-file-link' : ''}" href="${escapeHtml(href)}"${entry.archived ? '' : ' target="_blank" rel="noopener noreferrer"'}>${label}</a>`;
  }
  return `<button class="file-row" data-path="${escapeHtml(target)}"><span class="${entry.type === 'directory' ? 'folder-icon' : 'file-icon'}">${entry.type === 'directory' ? '▰' : '▤'}</span><span>${escapeHtml(entry.name)}</span><span class="file-chevron">›</span></button>`;
}

function lineCount(content) {
  const lines = content.split('\n');
  return lines.length > 1 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

const LANGUAGE_BY_EXTENSION = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  py: 'python', pyw: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala', groovy: 'groovy', gradle: 'groovy',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp', cs: 'csharp', fs: 'fsharp', vb: 'vbnet', m: 'objectivec', mm: 'objectivec',
  php: 'php', swift: 'swift', dart: 'dart', lua: 'lua', r: 'r', pl: 'perl', pm: 'perl', hs: 'haskell', ex: 'elixir', exs: 'elixir', erl: 'erlang', clj: 'clojure', zig: 'zig', nim: 'nim', jl: 'julia', sol: 'solidity',
  sh: 'bash', bash: 'bash', zsh: 'bash', ksh: 'bash', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', bat: 'batch', cmd: 'batch',
  html: 'markup', htm: 'markup', xhtml: 'markup', xml: 'markup', svg: 'markup', xaml: 'markup', csproj: 'markup', plist: 'markup', vue: 'markup', css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  json: 'json', jsonc: 'json', json5: 'json5', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'properties',
  md: 'markdown', markdown: 'markdown', sql: 'sql', graphql: 'graphql', gql: 'graphql', proto: 'protobuf', tf: 'hcl', hcl: 'hcl', nix: 'nix',
  diff: 'diff', patch: 'diff', asm: 'nasm', s: 'nasm', cmake: 'cmake', dockerfile: 'docker', makefile: 'makefile', mk: 'makefile', glsl: 'glsl', hlsl: 'hlsl', wgsl: 'wgsl', vim: 'vim', tex: 'latex'
};
const LANGUAGE_BY_NAME = { dockerfile: 'docker', makefile: 'makefile', gnumakefile: 'makefile', 'cmakelists.txt': 'cmake', '.gitignore': 'ignore', '.dockerignore': 'ignore', '.npmignore': 'ignore', '.env': 'bash', '.bashrc': 'bash', '.zshrc': 'bash', 'cargo.lock': 'toml', gemfile: 'ruby', rakefile: 'ruby', jenkinsfile: 'groovy' };
const MAX_HIGHLIGHT_BYTES = 512 * 1024;

function languageFor(relative) {
  const name = String(relative || '').split('/').pop().toLowerCase();
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const language = LANGUAGE_BY_NAME[name] || LANGUAGE_BY_EXTENSION[extension] || (name.startsWith('dockerfile') ? 'docker' : '');
  try { return language && typeof syntaxHighlighter !== 'undefined' && syntaxHighlighter.refractor.registered(language) ? language : ''; }
  catch { return ''; }
}

// Highlights the whole file, then splits the token tree into lines, re-opening token spans on each
// line so multi-line strings and comments stay coloured while every line keeps its own row and anchor.
function highlightedLines(content, language) {
  const lines = [[]];
  const walk = (node, classes) => {
    if (node.type === 'text') {
      node.value.split('\n').forEach((part, index) => {
        if (index > 0) lines.push([]);
        if (part) lines[lines.length - 1].push(classes.reduceRight((inner, name) => `<span class="${escapeHtml(name)}">${inner}</span>`, escapeHtml(part)));
      });
    } else if (node.children) {
      const name = node.type === 'element' ? [].concat(node.properties?.className || []).join(' ') : '';
      for (const child of node.children) walk(child, name ? [...classes, name] : classes);
    }
  };
  walk(syntaxHighlighter.refractor.highlight(content, language), []);
  return lines.map(parts => parts.join(''));
}

function codeLines(content, relative = '') {
  const language = content.length <= MAX_HIGHLIGHT_BYTES ? languageFor(relative) : '';
  let lines = null;
  if (language) {
    try { lines = highlightedLines(content, language); } catch { lines = null; }
  }
  if (!lines) lines = content.split('\n').map(line => escapeHtml(line));
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return `<div class="code-view"><table class="code-lines${language ? ` language-${escapeHtml(language)}` : ''}"><tbody>${lines.map((line, i) => `<tr id="L${i + 1}"><td class="line-number" data-line="${i + 1}">${i + 1}</td><td class="line-code">${line || ' '}</td></tr>`).join('')}</tbody></table></div>`;
}

function parseLineHash(hash) {
  const match = String(hash || '').match(/^#L(\d+)(?:-L(\d+))?$/);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2] || match[1]);
  return [Math.min(a, b), Math.max(a, b)];
}

function applyLineSelection(panel, range, scroll) {
  panel.querySelectorAll('.code-lines tr.selected').forEach(row => row.classList?.remove('selected'));
  if (!range) return;
  for (let line = range[0]; line <= range[1]; line++) panel.querySelector(`#L${line}`)?.classList.add('selected');
  if (scroll) panel.querySelector(`#L${range[0]}`)?.scrollIntoView({ block: 'center' });
}

async function showFiles(relative, fragment = '') {
  const repo = state.repo;
  const fileRequest = ++state.fileRequest;
  state.filePath = relative;
  const panel = $('#panel-files');
  panel.innerHTML = '<p class="panel-message">Loading files…</p>';
  let result;
  try { result = await request(snapshotUrl(repo, 'files', { path: relative })); }
  catch (error) {
    if (state.ref && (error.status === 404 || error.status === 400) && state.repo === repo) {
      state.ref = '';
      notice(`${error.message} Showing the default branch.`, 'error');
      return showFiles('', '');
    }
    throw error;
  }
  if (state.repo !== repo || state.filePath !== relative || state.fileRequest !== fileRequest) return;
  const header = fileToolbar(repo, relative, result);
  const lineRange = parseLineHash(fragment);
  if (location.pathname.startsWith('/repo/') && state.tab === 'files') updateFileUrl(relative, lineRange ? fragment : '');
  if (result.type !== 'directory' && result.type !== 'lfs' && /\.(?:png|jpe?g|gif|webp|avif|ico|bmp)$/i.test(relative)) {
    panel.innerHTML = `${header}<div class="file-info"><span>${size(result.size)} · image${state.ref ? ` · ${escapeHtml(shortRef(state.ref))}` : ''}</span></div><div class="image-view"><img src="${escapeHtml(snapshotUrl(repo, 'files', { path: relative, image: '1' }))}" alt="${escapeHtml(relative.split('/').pop())}"></div>`;
    return;
  }
  if (result.type === 'directory') {
    const commitBar = relative ? '' : '<div class="commit-bar" id="commit-bar"><span class="muted">Loading latest commit…</span></div>';
    panel.innerHTML = header + commitBar + (result.entries.length ? `<div class="file-list">${result.entries.map(entry => entryRow(relative, entry)).join('')}</div>` : '<p class="panel-message">This folder is empty.</p>');
    if (!relative) loadCommitBar(repo, $('#commit-bar'));
  } else if (result.type === 'file') {
    const isMarkdown = /\.(?:md|markdown)$/i.test(relative);
    const previewKind = isMarkdown ? 'markdown' : /\.(?:csv|tsv)$/i.test(relative) ? 'table' : /\.ipynb$/i.test(relative) ? 'notebook' : '';
    let preview = '';
    if (previewKind === 'markdown') preview = `<div class="markdown">${markdown(result.content, repo, relative)}</div>`;
    else if (previewKind === 'table') preview = tablePreview(result.content, relative);
    else if (previewKind === 'notebook') preview = notebookPreview(result.content, repo, relative) || '';
    const showCode = !preview || state.markdownView === 'code' || Boolean(lineRange);
    const toggle = preview ? `<span class="view-toggle"><button type="button" data-view="preview" class="${showCode ? '' : 'active'}">Preview</button><button type="button" data-view="code" class="${showCode ? 'active' : ''}">Code</button></span>` : '';
    const content = showCode ? codeLines(result.content, relative) : preview;
    panel.innerHTML = `${header}<div class="file-info"><span>${size(result.size)} · ${lineCount(result.content).toLocaleString()} ${lineCount(result.content) === 1 ? 'line' : 'lines'} · cached file${state.ref ? ` · ${escapeHtml(shortRef(state.ref))}` : ''}</span>${toggle}</div>${content}`;
    if (showCode) applyLineSelection(panel, lineRange, true);
    else if (fragment) {
      let anchor;
      try { anchor = decodeURIComponent(fragment.slice(1)); } catch { return; }
      const heading = [...panel.querySelectorAll('.markdown [id]')].find(element => element.id === `md-${anchor}`);
      if (heading) {
        for (let parent = heading.parentElement; parent && parent !== panel; parent = parent.parentElement) {
          if (parent.tagName === 'DETAILS') parent.open = true;
        }
        heading.scrollIntoView();
      }
    }
  } else if (result.type === 'lfs') {
    panel.innerHTML = `${header}<div class="lfs-notice"><strong>Stored with Git LFS.</strong> GitHub keeps this file (${size(result.lfs.size)}) in Large File Storage, which the archive does not download. Only the LFS pointer was cached.<pre>oid sha256:${escapeHtml(result.lfs.oid)}</pre></div>`;
  } else {
    panel.innerHTML = `${header}<p class="panel-message">${result.type === 'large' ? 'This file is too large to preview.' : 'This binary file cannot be previewed.'} Download it to view it.</p>`;
  }
}

// CSV/TSV: a small RFC 4180 parser (quoted fields, doubled quotes, newlines inside quotes).
function parseDelimited(text, delimiter, maxRows) {
  const rows = [];
  let row = [], field = '', quoted = false, i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
      if (rows.length >= maxRows) return { rows, truncated: i < text.length - 1 };
    } else field += char;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return { rows, truncated: false };
}

function tablePreview(content, relative) {
  const { rows, truncated } = parseDelimited(content, /\.tsv$/i.test(relative) ? '\t' : ',', 1001);
  if (!rows.length) return '<p class="panel-message">This file is empty.</p>';
  const [head, ...body] = rows;
  const width = Math.max(...rows.map(row => row.length));
  const cells = (row, tag) => Array.from({ length: width }, (_, i) => `<${tag}>${escapeHtml(row[i] ?? '')}</${tag}>`).join('');
  return `<div class="table-view"><table><thead><tr><th class="row-number">#</th>${cells(head, 'th')}</tr></thead><tbody>${body.map((row, i) => `<tr><td class="row-number">${i + 1}</td>${cells(row, 'td')}</tr>`).join('')}</tbody></table></div>${truncated ? '<p class="panel-note">Showing the first 1,000 rows. Download the file or switch to Code to see the rest.</p>' : ''}`;
}

// Jupyter notebooks: markdown and code cells with their text and image outputs.
function joinSource(value) {
  return Array.isArray(value) ? value.join('') : String(value ?? '');
}

function notebookOutput(output) {
  const stripAnsi = text => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  if (output.output_type === 'stream') return `<pre class="nb-output${output.name === 'stderr' ? ' nb-stderr' : ''}">${escapeHtml(stripAnsi(joinSource(output.text)))}</pre>`;
  if (output.output_type === 'error') return `<pre class="nb-output nb-stderr">${escapeHtml(stripAnsi((output.traceback || [`${output.ename}: ${output.evalue}`]).join('\n')))}</pre>`;
  const data = output.data || {};
  for (const type of ['image/png', 'image/jpeg', 'image/gif']) {
    const encoded = joinSource(data[type]).replace(/\s+/g, '');
    if (encoded && /^[A-Za-z0-9+/]+=*$/.test(encoded)) return `<div class="nb-image"><img src="data:${type};base64,${encoded}" alt="Cell output"></div>`;
  }
  if (data['text/markdown']) return `<div class="markdown nb-markdown-output">${markdown(joinSource(data['text/markdown']), null)}</div>`;
  if (data['text/plain']) return `<pre class="nb-output">${escapeHtml(stripAnsi(joinSource(data['text/plain'])))}</pre>`;
  if (data['text/html']) return '<p class="nb-note">HTML output is not shown in the archive.</p>';
  return '';
}

function notebookPreview(content, repo, relative) {
  let notebook;
  try { notebook = JSON.parse(content); } catch { return null; }
  if (!Array.isArray(notebook.cells)) return null;
  const language = String(notebook.metadata?.kernelspec?.language || notebook.metadata?.language_info?.name || 'python').toLowerCase();
  const highlight = source => {
    try {
      if (typeof syntaxHighlighter !== 'undefined' && syntaxHighlighter.refractor.registered(language)) return highlightedLines(source, language).join('\n');
    } catch { /* fall through */ }
    return escapeHtml(source);
  };
  return `<div class="notebook">${notebook.cells.map(cell => {
    const source = joinSource(cell.source);
    if (cell.cell_type === 'markdown') return `<div class="nb-cell nb-markdown"><div class="markdown">${markdown(source, repo, relative)}</div></div>`;
    if (cell.cell_type === 'code') {
      const count = cell.execution_count ?? ' ';
      return `<div class="nb-cell nb-code"><div class="nb-prompt">In [${escapeHtml(count)}]:</div><div class="nb-body"><pre class="nb-input">${highlight(source)}</pre>${(cell.outputs || []).map(notebookOutput).join('')}</div></div>`;
    }
    return `<div class="nb-cell"><pre class="nb-output">${escapeHtml(source)}</pre></div>`;
  }).join('')}</div>`;
}

async function showSearch(query) {
  const repo = state.repo;
  const panel = $('#panel-files');
  const fileRequest = ++state.fileRequest;
  panel.innerHTML = `${fileToolbar(repo, '', { type: 'directory' })}<p class="panel-message">Searching for “${escapeHtml(query)}”…</p>`;
  panel.querySelector('.code-search input').value = query;
  let data;
  try { data = await request(snapshotUrl(repo, 'search', { q: query })); }
  catch (error) {
    if (state.fileRequest === fileRequest) panel.querySelector('.panel-message').textContent = error.message;
    return;
  }
  if (state.repo !== repo || state.fileRequest !== fileRequest) return;
  const groups = new Map();
  for (const item of data.results) {
    if (!groups.has(item.path)) groups.set(item.path, []);
    groups.get(item.path).push(item);
  }
  const lower = query.toLowerCase();
  const mark = text => {
    const index = text.toLowerCase().indexOf(lower);
    return index === -1 ? escapeHtml(text) : `${escapeHtml(text.slice(0, index))}<mark>${escapeHtml(text.slice(index, index + query.length))}</mark>${escapeHtml(text.slice(index + query.length))}`;
  };
  const summary = `${data.results.length}${data.truncated ? '+' : ''} ${data.results.length === 1 ? 'match' : 'matches'} in ${groups.size} ${groups.size === 1 ? 'file' : 'files'}${data.truncated ? ' · showing the first results' : ''}`;
  panel.querySelector('.panel-message').outerHTML = `<div class="search-summary"><span>${summary}</span><button type="button" class="link-button" data-path="">Clear search</button></div>` +
    (groups.size ? [...groups].map(([file, items]) => `<div class="search-file"><button type="button" class="search-file-name" data-path="${escapeHtml(file)}">${escapeHtml(file)}</button>${items.map(item => `<button type="button" class="search-line" data-path="${escapeHtml(file)}" data-line="${item.line}"><span class="line-number">${item.line}</span><code>${mark(item.text)}</code></button>`).join('')}</div>`).join('') : '<p class="panel-message">No matches.</p>');
}

async function loadTree() {
  const repo = state.repo;
  const key = `${repo.owner}/${repo.repo}@${repo.version || ''}#${state.ref}`;
  if (state.tree && state.tree.key === key) return state.tree.paths;
  const data = await request(snapshotUrl(repo, 'tree'));
  state.tree = { key, paths: data.paths };
  return data.paths;
}

function fuzzyScore(pathText, query) {
  const text = pathText.toLowerCase();
  const direct = text.indexOf(query);
  if (direct !== -1) return 1000 - direct - text.length / 100 + (text.lastIndexOf('/') < direct ? 200 : 0);
  let position = 0, score = 0;
  for (const char of query) {
    const found = text.indexOf(char, position);
    if (found === -1) return -1;
    score += found === position ? 3 : 1;
    position = found + 1;
  }
  return score - text.length / 100;
}

const finder = { items: [], index: 0 };
async function openFinder() {
  if (!state.repo) return;
  $('#finder').hidden = false;
  $('#finder-input').value = '';
  $('#finder-results').innerHTML = '<p class="panel-message">Loading file list…</p>';
  $('#finder-input').focus();
  try { await loadTree(); renderFinder(); }
  catch (error) { $('#finder-results').innerHTML = `<p class="panel-message">${escapeHtml(error.message)}</p>`; }
}

function renderFinder() {
  const query = $('#finder-input').value.trim().toLowerCase();
  const paths = state.tree ? state.tree.paths : [];
  finder.items = (query ? paths.map(item => [item, fuzzyScore(item, query)]).filter(([, score]) => score >= 0).sort((a, b) => b[1] - a[1]).map(([item]) => item) : paths).slice(0, 50);
  finder.index = 0;
  $('#finder-results').innerHTML = finder.items.length ? finder.items.map((item, i) => `<button type="button" class="finder-item${i === 0 ? ' active' : ''}" role="option" data-index="${i}">${escapeHtml(item)}</button>`).join('') : '<p class="panel-message">No matching files.</p>';
}

function closeFinder() { $('#finder').hidden = true; }

function pickFinder(index) {
  const item = finder.items[index];
  if (!item) return;
  closeFinder();
  if (state.tab !== 'files') { state.filePath = item; selectTab('files'); }
  else showFiles(item).catch(showError);
}

async function showCommits(skip) {
  const repo = state.repo;
  const panel = $('#panel-commits');
  if (!skip) panel.innerHTML = '<p class="panel-message">Loading commits…</p>';
  const data = await request(snapshotUrl(repo, 'commits', { limit: '30', skip: String(skip) }));
  if (state.repo !== repo) return;
  const rows = data.commits.map(commit => `<div class="commit-row">
      <div><div class="commit-title">${escapeHtml(commit.message)}</div><div class="commit-sub">${escapeHtml(commit.author)} committed ${escapeHtml(date(commit.date))}</div></div>
      <div class="commit-actions"><code title="${escapeHtml(commit.sha)}">${escapeHtml(commit.sha.slice(0, 7))}</code><button type="button" class="tool-button browse-commit" data-sha="${escapeHtml(commit.sha)}" title="Browse the files at this commit">Browse files</button></div>
    </div>`).join('');
  const heading = `<div class="panel-heading"><span>⟲ &nbsp; Commits on ${escapeHtml(shortRef(state.ref))}</span><span>${data.total.toLocaleString()} ${data.total === 1 ? 'COMMIT' : 'COMMITS'}</span></div>`;
  const shallow = data.shallow ? '<p class="panel-note">This snapshot only includes the latest commit. An admin can enable full Git history for this repository; the next snapshot will include every commit.</p>' : '';
  const more = skip + data.commits.length < data.total ? `<button type="button" class="secondary-button load-more" data-skip="${skip + data.commits.length}">Load more</button>` : '';
  if (!skip) panel.innerHTML = heading + shallow + `<div class="commit-list">${rows || '<p class="panel-message">No commits are available for this snapshot.</p>'}</div>` + more;
  else {
    panel.querySelector('.load-more')?.remove();
    panel.querySelector('.commit-list').insertAdjacentHTML('beforeend', rows);
    panel.insertAdjacentHTML('beforeend', more);
  }
}

function snapshotOption(item, selected) {
  const value = item.version || 'latest';
  return `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${item.version ? 'Saved' : 'Latest'} · ${escapeHtml(dateTime(item.cachedAt))}${item.commit ? ` · ${escapeHtml(item.commit.slice(0, 7))}` : ''}</option>`;
}

async function showCompare(from, to) {
  const repo = state.repo;
  const panel = $('#panel-compare');
  const list = state.versions.length ? state.versions : [{ ...repo, version: '' }];
  if (list.length < 2) {
    panel.innerHTML = '<div class="panel-heading"><span>⇄ &nbsp; Compare snapshots</span></div><p class="panel-message">Only one snapshot is saved so far. When GitHub changes and a new snapshot is saved, you can compare them here.</p>';
    return;
  }
  const current = repo.version || 'latest';
  const toValue = to || current;
  const fromValue = from || (list.map(item => item.version || 'latest').find(value => value !== toValue && list.findIndex(item => (item.version || 'latest') === value) > list.findIndex(item => (item.version || 'latest') === toValue)) || list.map(item => item.version || 'latest').find(value => value !== toValue));
  panel.innerHTML = `<div class="compare-bar"><label>Base <select class="compare-from">${list.map(item => snapshotOption(item, fromValue)).join('')}</select></label><span aria-hidden="true">→</span><label>Compare <select class="compare-to">${list.map(item => snapshotOption(item, toValue)).join('')}</select></label></div><p class="panel-message">Comparing…</p>`;
  const data = await request(`${base(repo)}/compare?${new URLSearchParams({ from: fromValue, to: toValue })}`);
  if (state.repo !== repo || state.tab !== 'compare') return;
  const badge = { added: 'A', removed: 'D', modified: 'M' };
  const releaseNotes = [...data.releases.added.map(tag => `<span class="badge badge-added">+ ${escapeHtml(tag)}</span>`), ...data.releases.removed.map(tag => `<span class="badge badge-danger">− ${escapeHtml(tag)}</span>`)].join(' ');
  panel.querySelector('.panel-message').outerHTML = `<div class="compare-summary"><span><strong>${data.files.length}${data.truncated ? '+' : ''}</strong> changed ${data.files.length === 1 ? 'file' : 'files'}</span><span class="added-text">+${data.summary.added} added</span><span class="modified-text">~${data.summary.modified} modified</span><span class="removed-text">−${data.summary.removed} removed</span>${data.from.commit && data.to.commit ? `<span class="muted"><code>${escapeHtml(data.from.commit.slice(0, 7))}</code> → <code>${escapeHtml(data.to.commit.slice(0, 7))}</code></span>` : ''}</div>` +
    (releaseNotes ? `<div class="compare-releases">Releases: ${releaseNotes}</div>` : '') +
    (data.files.length ? `<div class="compare-files">${data.files.map(item => `<div class="compare-file" data-status="${item.status}"><button type="button" class="compare-file-name" data-file="${escapeHtml(item.path)}"><span class="change-badge change-${item.status}">${badge[item.status]}</span>${escapeHtml(item.path)}<span class="file-chevron">›</span></button><div class="diff" hidden></div></div>`).join('')}</div>` : '<p class="panel-message">No file changes between these snapshots.</p>');
}

function renderDiff(text) {
  return `<pre class="diff-view">${text.split('\n').map(line => {
    const kind = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('\\') ? 'meta' : '';
    return `<span class="diff-line ${kind}">${escapeHtml(line) || ' '}</span>`;
  }).join('')}</pre>`;
}

async function toggleDiff(button) {
  const container = button.nextElementSibling;
  if (!container.hidden) { container.hidden = true; return; }
  container.hidden = false;
  if (container.dataset.loaded) return;
  container.innerHTML = '<p class="panel-message">Loading diff…</p>';
  const panel = $('#panel-compare');
  const params = new URLSearchParams({ from: panel.querySelector('.compare-from').value, to: panel.querySelector('.compare-to').value, path: button.dataset.file });
  try {
    const data = await request(`${base(state.repo)}/compare-file?${params}`);
    container.dataset.loaded = '1';
    container.innerHTML = data.tooLarge ? '<p class="panel-message">This file is too large to diff in the browser.</p>' :
      data.binary ? '<p class="panel-message">Binary file changed.</p>' : data.diff ? renderDiff(data.diff) : '<p class="panel-message">Only file metadata changed.</p>';
  } catch (error) { container.innerHTML = `<p class="panel-message error-text">${escapeHtml(error.message)}</p>`; }
}

async function loadSite() {
  state.site = await request('/api/site');
  if (state.site.submissionsOpen === false && !state.site.admin) {
    $('#cache-button').disabled = true;
    $('#repo-url').placeholder = 'The archive is not accepting new repositories right now';
  }
}

function formatBytes(value) {
  if (!Number.isFinite(value)) return 'Unknown';
  return value < 1073741824 ? size(value) : `${(value / 1073741824).toFixed(2)} GB`;
}

const ADMIN_SECTIONS = [
  ['overview', 'Overview'],
  ['repositories', 'Repositories'],
  ['activity', 'Activity'],
  ['requests', 'Removal requests'],
  ['settings', 'Settings'],
  ['account', 'Account & security']
];
const SETTING_GROUPS = [
  ['archive', 'Archive limits', 'What a snapshot may contain and how many repositories the archive accepts.'],
  ['github', 'GitHub', 'How the archive talks to GitHub.'],
  ['storage', 'Snapshots & storage', 'How many old snapshots are kept and how they are stored.'],
  ['notifications', 'Notifications', 'Get a message when something important happens. Anyone can also follow new snapshots and removals through the public feed at /feed.xml.'],
  ['site', 'Public site', 'How the site describes itself to search engines and link previews.']
];

function adminHeader(signedIn) {
  return `<div class="eyebrow"><span class="spark">✳</span> RAXCACHE</div>
    <div class="admin-heading"><h1>Admin</h1>${signedIn ? '<button type="button" class="secondary-button" id="admin-logout">Sign out</button>' : ''}</div>`;
}

async function renderAdmin() {
  const view = $('#admin-view');
  view.innerHTML = `${adminHeader(false)}<p class="panel-message">Loading…</p>`;
  await loadSite().catch(() => {});
  if (!state.site.admin) {
    view.innerHTML = `${adminHeader(false)}
      <form id="admin-login" class="admin-form admin-login"><label for="admin-password">Password</label><div class="form-entry"><input id="admin-password" type="password" required autocomplete="current-password"><button type="submit" class="secondary-button">Sign in</button></div></form>`;
    return;
  }
  let overview, settings;
  try {
    [overview, settings] = await Promise.all([request(`${state.adminPath}/api/overview`), request(`${state.adminPath}/api/config`)]);
  } catch (error) {
    if (error.status === 401) { await loadSite().catch(() => {}); if (!state.site.admin) return renderAdmin(); }
    view.innerHTML = `${adminHeader(true)}
      <div class="notice error admin-load-error"><strong>The admin panel could not load.</strong> ${escapeHtml(error.message)}<br><small>The server log has more detail.</small> <button type="button" class="secondary-button" id="admin-retry">Try again</button></div>`;
    return;
  }
  state.admin = { overview, settings };
  watchUsage();
  const open = overview.requests.filter(item => !item.resolved).length;
  view.innerHTML = `${adminHeader(true)}
    ${settings.temporaryPassword ? `<div class="notice error temp-password">You are signed in with the temporary password created on first start. <button type="button" class="link-button" data-section="account">Choose your own password</button> — until you do, it is readable in ${escapeHtml(settings.loginFile)}.</div>` : ''}
    <div class="admin-shell">
      <nav class="admin-nav" aria-label="Admin sections">${ADMIN_SECTIONS.map(([id, label]) => `<button type="button" class="admin-nav-item${state.adminSection === id ? ' active' : ''}" data-section="${id}">${label}${id === 'requests' && open ? ` <span class="count">${open}</span>` : ''}</button>`).join('')}</nav>
      <div class="admin-main" id="admin-main"></div>
    </div>`;
  renderAdminSection();
}

function usageTotalText(usage) { return usage.total === null ? 'Calculating…' : formatBytes(usage.total); }
function usageNoteText(data) {
  return data.usage.total === null ? 'Adding up the archive in the background; this updates by itself'
    : `Unchanged files shared between snapshots are counted once${data.config.dedupe ? '' : ' (sharing is off)'}${data.usage.calculating ? ' · updating…' : ''}`;
}
function diskCell(usage) {
  return usage.bytes === undefined ? '<span class="muted">…</span>'
    : `${formatBytes(usage.bytes)}<div class="muted small">${usage.snapshots || 1} ${usage.snapshots === 1 ? 'snapshot' : 'snapshots'}</div>`;
}

// Puts fresh disk figures into the page where they are shown, leaving everything else (scroll
// position, open panels, half-typed values) exactly as it is.
function applyUsage(overview) {
  const total = $('.usage-total');
  if (total) total.textContent = usageTotalText(overview.usage);
  const note = $('.usage-note');
  if (note) note.textContent = usageNoteText(overview);
  document.querySelectorAll('.repo-row').forEach(row => {
    const cell = row.querySelector('.repo-disk');
    const html = diskCell(overview.usage.perRepo[`${row.dataset.owner}/${row.dataset.repo}`] || {});
    if (cell && cell.innerHTML !== html) cell.innerHTML = html;
  });
}

// While disk usage is still being added up, check back every few seconds and update the figures.
let usageTimer = null;
function watchUsage() {
  clearTimeout(usageTimer);
  if (!state.admin?.overview?.usage?.calculating) return;
  usageTimer = setTimeout(async () => {
    if (!state.admin || !$('#admin-main')) return;
    try {
      const overview = await request(`${state.adminPath}/api/overview`);
      if (!state.admin || !$('#admin-main')) return;
      state.admin.overview = overview;
      applyUsage(overview);
    } catch { /* try again on the next round */ }
    watchUsage();
  }, 4000);
}

function renderAdminSection() {
  const main = $('#admin-main');
  if (!main || !state.admin) return;
  const { overview: data, settings } = state.admin;
  const section = state.adminSection || 'overview';
  document.querySelectorAll('.admin-nav-item').forEach(item => item.classList.toggle('active', item.dataset.section === section));
  clearTimeout(state.activityTimer);
  if (section === 'activity') { main.innerHTML = '<h2>Activity</h2><p class="panel-message">Loading…</p>'; refreshActivity().catch(showError); return; }
  if (section === 'overview') {
    const removed = data.repos.filter(repo => repo.removed).length;
    const hidden = data.repos.filter(repo => repo.visibility !== 'public').length;
    const failing = Object.values(data.statuses).filter(status => status.error).length;
    const open = data.requests.filter(item => !item.resolved).length;
    main.innerHTML = `<h2>Overview</h2>
      <div class="admin-cards">
        <div class="admin-card"><span>Disk used</span><strong class="usage-total">${usageTotalText(data.usage)}</strong><small class="usage-note">${usageNoteText(data)}</small></div>
        <div class="admin-card"><span>Repositories</span><strong>${data.repos.length} / ${data.config.maxRepositories}</strong><small>${data.config.maxSnapshots ? `Keeping the newest ${data.config.maxSnapshots} saved snapshots each` : 'Keeping every snapshot'}</small></div>
        <div class="admin-card"><span>GitHub API</span><strong>${data.config.githubToken ? 'Token set' : 'No token'}</strong><small>${data.config.githubToken ? '5,000 requests per hour' : '60 requests per hour · add a token in Settings'}</small></div>
        <div class="admin-card"><span>Public submissions</span><strong>${data.settings.submissionsOpen ? 'Open' : 'Closed'}</strong><small><label class="check"><input type="checkbox" id="admin-submissions"${data.settings.submissionsOpen ? ' checked' : ''}> Visitors can add new repositories</label></small></div>
      </div>
      <h3>Needs attention</h3>
      <ul class="attention">
        <li><button type="button" class="link-button" data-section="requests">${open} open removal ${open === 1 ? 'request' : 'requests'}</button></li>
        <li><button type="button" class="link-button" data-section="repositories">${failing} ${failing === 1 ? 'repository' : 'repositories'} with a failed last check</button></li>
        <li><button type="button" class="link-button" data-section="repositories">${removed} removed from GitHub</button> · ${hidden} hidden or taken down</li>
      </ul>`;
  } else if (section === 'repositories') {
    const defaultReleases = state.admin.settings.settings.find(item => item.key === 'MAX_RELEASES').value;
    const defaultSnapshots = state.admin.settings.settings.find(item => item.key === 'MAX_SNAPSHOTS').value;
    const open = state.adminOpenRepos || (state.adminOpenRepos = new Set());
    const rows = data.repos.map(repo => {
      const key = `${repo.owner}/${repo.repo}`;
      const usage = data.usage.perRepo[key] || {};
      const status = data.statuses[key] || {};
      const expanded = open.has(key);
      const id = `repo-options-${data.repos.indexOf(repo)}`;
      const attrs = `data-owner="${escapeHtml(repo.owner)}" data-repo="${escapeHtml(repo.repo)}"`;
      const badges = [
        repo.visibility === 'hidden' ? '<span class="badge">hidden</span>' : '',
        repo.visibility === 'takedown' ? '<span class="badge badge-danger">taken down</span>' : '',
        repo.removed ? '<span class="badge badge-danger">removed from GitHub</span>' : '',
        repo.locked ? '<span class="badge">locked</span>' : ''
      ].join('');
      return `<tr class="repo-row${expanded ? ' open' : ''}" ${attrs}>
        <td><div class="repo-name"><a class="cached-file-link" href="/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}">${escapeHtml(repo.fullName || key)}</a>${badges}</div>
          <div class="muted small">${status.error ? `<span class="error-text">Last check failed: ${escapeHtml(status.error)}</span>` : `Last checked ${escapeHtml(dateTime(status.lastSuccess))}`}</div>
          ${optionSummary(repo.statusOptions) ? `<div class="muted small repo-summary">${optionSummary(repo.statusOptions)}</div>` : ''}</td>
        <td class="num repo-disk">${diskCell(usage)}</td>
        <td><div class="admin-actions row-actions"><button type="button" class="tool-button admin-check"${status.running ? ' disabled' : ''}>${status.running ? 'Checking…' : 'Check now'}</button><button type="button" class="tool-button admin-toggle" aria-expanded="${expanded}" aria-controls="${id}">Options <span class="chevron" aria-hidden="true">▾</span></button></div></td>
      </tr>
      <tr class="repo-options" id="${id}" ${attrs}${expanded ? '' : ' hidden'}><td colspan="3"><div class="repo-options-grid">
        <fieldset><legend>Access</legend>
          <label class="inline-field">Visibility <select class="admin-visibility" aria-label="Visibility of ${escapeHtml(key)}">${['public', 'hidden', 'takedown'].map(value => `<option value="${value}"${repo.visibility === value ? ' selected' : ''}>${value === 'takedown' ? 'taken down' : value}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" class="admin-locked"${repo.locked ? ' checked' : ''}> Locked (no automatic or visitor checks)</label>
        </fieldset>
        <fieldset><legend>Snapshot contents</legend>
          <label class="check"><input type="checkbox" class="admin-full admin-option"${repo.statusOptions.fullHistory ? ' checked' : ''}> Full history</label>
          <label class="check"><input type="checkbox" class="admin-refs admin-option"${repo.statusOptions.allRefs ? ' checked' : ''}> Branches &amp; tags</label>
          <label class="inline-field">Releases <input type="number" class="admin-releases admin-option" min="1" max="100" step="1" placeholder="${defaultReleases}" value="${repo.statusOptions.releases ?? ''}"></label>
          <label class="inline-field">Wiki ${triState('admin-wiki', repo.statusOptions.wiki)}</label>
          <label class="inline-field">Issues ${triState('admin-issues', repo.statusOptions.issues)}</label>
          <label class="inline-field" title="Older snapshots kept for this repository. Empty follows Settings; 0 keeps all of them.">Saved snapshots <input type="number" class="admin-keep admin-option" min="0" max="1000" step="1" placeholder="${defaultSnapshots || 'all'}" value="${repo.statusOptions.maxSnapshots ?? ''}"></label>
          <small class="muted options-status" aria-live="polite">Applies from the next snapshot.</small>
        </fieldset>
        <fieldset class="snapshot-fieldset"><legend>Snapshots</legend>
          <div class="snapshot-list" data-loaded="false"><span class="muted small">Loading…</span></div>
        </fieldset>
        <fieldset class="danger-zone"><legend>Delete</legend>
          <p class="muted small">Removes the repository and all of its snapshots from the archive. This cannot be undone.</p>
          <button type="button" class="tool-button danger admin-delete">Delete repository</button>
        </fieldset>
      </div></td></tr>`;
    }).join('');
    main.innerHTML = `<h2>Repositories</h2>
      <p class="muted admin-intro">Open <strong>Options</strong> on a repository to change who can see it, what each snapshot saves, or delete it. Hidden repositories return “not found” to visitors; taken-down ones show a removal notice.</p>
      ${data.repos.length > 5 ? '<input type="search" class="admin-repo-filter" placeholder="Filter repositories…" aria-label="Filter repositories">' : ''}
      <div class="admin-table-wrap"><table class="admin-table repo-table"><thead><tr><th>Repository</th><th>Disk</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="muted">No repositories yet.</td></tr>'}</tbody></table></div>`;
    document.querySelectorAll('.repo-options:not([hidden])').forEach(panel => loadSnapshotList(panel).catch(() => {}));
  } else if (section === 'requests') {
    const requests = data.requests.map(item => `<div class="request${item.resolved ? ' resolved' : ''}" data-id="${escapeHtml(item.id)}">
        <div><strong>${escapeHtml(item.repository)}</strong> <span class="muted">· ${escapeHtml(dateTime(item.receivedAt))}${item.contact ? ` · ${escapeHtml(item.contact)}` : ''}${item.resolved ? ' · resolved' : ''}</span></div>
        <p>${escapeHtml(item.reason)}</p>
        <div class="admin-actions"><button type="button" class="tool-button request-resolve">${item.resolved ? 'Reopen' : 'Mark resolved'}</button><button type="button" class="tool-button danger request-delete">Delete</button></div>
      </div>`).join('');
    main.innerHTML = `<h2>Removal requests</h2><p class="muted admin-intro">Sent from the form on the legal page. To act on one, change the repository's visibility under Repositories.</p><div class="requests">${requests || '<p class="muted">No removal requests.</p>'}</div>`;
  } else if (section === 'settings') {
    main.innerHTML = `<h2>Settings</h2>
      <p class="muted admin-intro">Changes apply immediately and are saved with the archive, so the container needs no environment variables. A setting saved here takes priority over an environment variable of the same name.</p>
      ${SETTING_GROUPS.map(([group, title, description]) => settingsForm(group, title, description, settings.settings.filter(setting => setting.group === group))).join('')}
      <section class="settings-group"><h3>Server</h3><p class="muted">Fixed when the app starts, so they cannot be changed here.</p>
        ${settings.server.map(item => `<div class="setting-row"><div class="setting-label">${escapeHtml(item.key)}</div><div class="setting-field"><code class="setting-readonly">${escapeHtml(item.value)}</code><div class="setting-help">${escapeHtml(item.help)}</div></div></div>`).join('')}
      </section>`;
  } else if (section === 'account') {
    const pathSetting = settings.settings.find(setting => setting.key === 'ADMIN_PATH');
    main.innerHTML = `<h2>Account &amp; security</h2>
      <section class="settings-group"><h3>Admin page address</h3>
        <form class="admin-form" id="admin-path-form">
          <label for="admin-path-input">Address</label>
          <input id="admin-path-input" required maxlength="101" spellcheck="false" value="${escapeHtml(settings.adminPath)}">
          <small class="muted">${escapeHtml(pathSetting.help)} ${sourceText(pathSetting)}</small>
          <div class="form-actions"><button type="submit" class="secondary-button">Move admin page</button><span class="save-status" role="status"></span></div>
        </form>
      </section>
      <section class="settings-group"><h3>Sign-in file</h3>
        <p class="muted">The admin page address${settings.temporaryPassword ? ' and the temporary password are' : ' is'} saved in <code>${escapeHtml(settings.loginFile)}</code> on the server, so you can find it again.${settings.temporaryPassword ? ' The password line disappears once you change the password below.' : ''}</p>
      </section>
      <section class="settings-group"><h3>Change password</h3>
        <form class="admin-form" id="admin-password-form">
          <label for="pw-current">Current password</label><input id="pw-current" type="password" required autocomplete="current-password">
          <label for="pw-new">New password <span class="muted">(at least 10 characters)</span></label><input id="pw-new" type="password" required minlength="10" maxlength="200" autocomplete="new-password">
          <label for="pw-confirm">Confirm new password</label><input id="pw-confirm" type="password" required minlength="10" maxlength="200" autocomplete="new-password">
          ${settings.temporaryPassword ? '<small class="muted">Your current password is the temporary one from the sign-in file.</small>' : ''}
          ${settings.passwordSource === 'env' ? '<small class="muted">The password currently comes from the ADMIN_PASSWORD environment variable. Saving a new one here replaces it, and you can then remove the variable.</small>' : ''}
          <div class="form-actions"><button type="submit" class="secondary-button">Change password</button><span class="save-status" role="status"></span></div>
        </form>
      </section>`;
  }
}

function triState(className, value) {
  return `<select class="${className} admin-option">${[['', 'Default'], ['on', 'On'], ['off', 'Off']].map(([key, label]) => `<option value="${key}"${(value === true ? 'on' : value === false ? 'off' : '') === key ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
}

// Short description of the options that differ from the defaults, shown under the repository name.
function optionSummary(options) {
  const parts = [];
  if (options.fullHistory) parts.push('full history');
  if (options.allRefs) parts.push('branches & tags');
  if (options.releases) parts.push(`${options.releases} ${options.releases === 1 ? 'release' : 'releases'}`);
  if (options.wiki !== null && options.wiki !== undefined) parts.push(`wiki ${options.wiki ? 'on' : 'off'}`);
  if (options.issues !== null && options.issues !== undefined) parts.push(`issues ${options.issues ? 'on' : 'off'}`);
  if (options.maxSnapshots !== null && options.maxSnapshots !== undefined) parts.push(options.maxSnapshots === 0 ? 'every snapshot kept' : `${options.maxSnapshots} older ${options.maxSnapshots === 1 ? 'snapshot' : 'snapshots'} kept`);
  return parts.length ? `Saves ${escapeHtml(parts.join(' · '))}` : '';
}

// Fills the "Snapshots" box in a repository's options with its snapshots and delete buttons.
async function loadSnapshotList(panel, force = false) {
  const list = panel.querySelector('.snapshot-list');
  if (!list || (list.dataset.loaded === 'true' && !force)) return;
  const data = await request(`${state.adminPath}/api/repos/${encodeURIComponent(panel.dataset.owner)}/${encodeURIComponent(panel.dataset.repo)}/snapshots`);
  list.dataset.loaded = 'true';
  const older = data.snapshots.length - 1;
  list.innerHTML = `<p class="muted small snapshot-limit">${older} older ${older === 1 ? 'snapshot' : 'snapshots'} saved · ${data.limit > 0 ? `keeping the newest ${data.limit}` : 'keeping all of them'}</p>
    <ol class="snapshot-items">${data.snapshots.map((item, index) => {
      const over = !item.current && data.limit > 0 && index > data.limit;
      return `<li class="snapshot-item${item.current ? ' current' : ''}${over ? ' over-limit' : ''}">
        <span class="snapshot-when">${escapeHtml(dateTime(item.cachedAt))}</span>
        <span class="snapshot-detail muted">${item.commit ? `<code>${escapeHtml(item.commit.slice(0, 7))}</code>` : ''}${item.releases ? ` · ${item.releases} ${item.releases === 1 ? 'release' : 'releases'}` : ''}</span>
        ${item.current ? '<span class="badge">current</span>' : `${over ? '<span class="badge badge-danger" title="Deleted by Clean up now or at the next snapshot">over limit</span>' : ''}<button type="button" class="link-button danger-link admin-snapshot-delete" data-version="${escapeHtml(item.version)}" data-when="${escapeHtml(dateTime(item.cachedAt))}">Delete</button>`}
      </li>`;
    }).join('')}</ol>`;
}

function rowOptions(row) {
  const tri = value => (value === 'on' ? true : value === 'off' ? false : null);
  const releases = row.querySelector('.admin-releases').value.trim();
  return {
    fullHistory: row.querySelector('.admin-full').checked, allRefs: row.querySelector('.admin-refs').checked,
    releases: releases ? Number(releases) : null, wiki: tri(row.querySelector('.admin-wiki').value), issues: tri(row.querySelector('.admin-issues').value),
    maxSnapshots: row.querySelector('.admin-keep').value.trim() === '' ? null : Number(row.querySelector('.admin-keep').value)
  };
}

function progressBar(job) {
  const p = job.progress;
  if (!p) return '';
  const done = p.totalBytes ? Math.min(100, Math.round((p.bytesDownloaded / p.totalBytes) * 100)) : null;
  return `<div class="job-progress"><div class="bar${done === null ? ' indeterminate' : ''}"><span class="bar-fill" data-width="${done ?? 100}"></span></div><span class="muted small">File ${p.fileNumber} of ${p.fileCount} · ${escapeHtml(p.fileName)} · ${size(p.bytesDownloaded)}${p.totalBytes ? ` of ${size(p.totalBytes)}` : ''}</span></div>`;
}

function eventLine(event) {
  const icons = { removed: '🚫', restored: '✅', renamed: '↪️', snapshot: '📦', takedown_request: '📨', test: '👋' };
  const text = event.type === 'removed' ? `${event.repo} disappeared from GitHub` : event.type === 'restored' ? `${event.repo} is back on GitHub`
    : event.type === 'renamed' ? `${event.repo} moved to ${event.renamedTo}` : event.type === 'snapshot' ? `${event.isNew ? 'Archived' : 'New snapshot of'} ${event.repo}`
      : event.type === 'takedown_request' ? `Removal request for ${event.repository}` : event.type;
  return `<li><span class="event-icon" aria-hidden="true">${icons[event.type] || '•'}</span><span>${escapeHtml(text)}</span><span class="muted small">${escapeHtml(dateTime(event.at))}</span></li>`;
}

function renderActivity(data) {
  const jobs = data.jobs.map(job => `<div class="job ${escapeHtml(job.status)}">
      <div class="job-head"><span class="job-status">${job.status === 'running' ? '<span class="spinner" aria-hidden="true"></span> Running' : job.status === 'complete' ? (job.changed ? '✓ New snapshot' : '✓ Up to date') : '✕ Failed'}</span>
        <strong>${escapeHtml(job.repo || '')}</strong><span class="muted small">${job.trigger === 'scheduled' ? 'Scheduled check' : 'Started by hand'} · ${escapeHtml(dateTime(job.startedAt))}</span></div>
      <div class="job-message${job.status === 'error' ? ' error-text' : ''}">${escapeHtml(job.message || '')}</div>${job.status === 'running' ? progressBar(job) : ''}</div>`).join('');
  return `<h2>Activity</h2><p class="muted admin-intro">Checks running now and finished in the last hour. This page updates itself while a check runs.</p>
    <div class="jobs">${jobs || '<p class="muted">No checks in the last hour.</p>'}</div>
    <h3>Recent events</h3><ul class="events">${data.events.map(eventLine).join('') || '<li class="muted">Nothing yet.</li>'}</ul>`;
}

function sizeBars(container) {
  container.querySelectorAll('.bar-fill[data-width]').forEach(bar => bar.style.setProperty('width', `${bar.dataset.width}%`));
}

async function refreshActivity() {
  if (state.adminSection !== 'activity' || !$('#admin-main')) return;
  const data = await request(`${state.adminPath}/api/activity`);
  if (state.adminSection !== 'activity') return;
  const scroll = window.scrollY;
  $('#admin-main').innerHTML = renderActivity(data);
  if (window.scrollY !== scroll) window.scrollTo(0, scroll);
  sizeBars($('#admin-main'));
  clearTimeout(state.activityTimer);
  if (data.jobs.some(job => job.status === 'running')) state.activityTimer = setTimeout(() => refreshActivity().catch(() => {}), 1500);
}

function sourceText(setting) {
  if (setting.source === 'saved') return '<span class="setting-source source-saved">Saved in admin</span>';
  if (setting.source === 'env') return `<span class="setting-source source-env">Environment variable: ${escapeHtml(setting.key)}</span>`;
  return '<span class="setting-source">Default</span>';
}

function settingInput(setting) {
  const id = `setting-${setting.key}`;
  if (setting.type === 'bool') return `<label class="check"><input type="checkbox" id="${id}" data-key="${setting.key}"${setting.value ? ' checked' : ''}> ${setting.value ? 'On' : 'Off'}</label>`;
  if (setting.type.startsWith('secret')) return `<input id="${id}" data-key="${setting.key}" type="password" autocomplete="off" spellcheck="false" placeholder="${setting.isSet ? '•••••••• set · type to replace' : 'Not set'}">`;
  if (setting.type === 'int') return `<div class="input-unit"><input id="${id}" data-key="${setting.key}" type="number" inputmode="numeric" step="1"${setting.min !== null ? ` min="${setting.min}"` : ''}${setting.max !== null ? ` max="${setting.max}"` : ''} value="${escapeHtml(setting.value)}">${setting.unit ? `<span>${escapeHtml(setting.unit)}</span>` : ''}</div>`;
  return `<input id="${id}" data-key="${setting.key}" type="text" spellcheck="false" value="${escapeHtml(setting.value)}" placeholder="${setting.type === 'url' ? 'https://archive.example.com' : ''}">`;
}

function settingsForm(group, title, description, settings) {
  return `<section class="settings-group"><h3>${escapeHtml(title)}</h3><p class="muted">${escapeHtml(description)}</p>
    <form class="settings-form" data-group="${group}">
      ${settings.map(setting => `<div class="setting-row">
        <label class="setting-label" for="setting-${setting.key}">${escapeHtml(setting.label)}<code>${escapeHtml(setting.key)}</code></label>
        <div class="setting-field">${settingInput(setting)}
          <div class="setting-help">${escapeHtml(setting.help)}</div>
          <div class="setting-meta">${sourceText(setting)}${setting.source !== 'default' && !setting.type.startsWith('secret') && setting.default !== null && setting.default !== '' ? ` <span class="muted">· default ${escapeHtml(setting.default === true ? 'on' : setting.default === false ? 'off' : setting.default)}</span>` : ''}
            ${setting.source === 'saved' ? `<button type="button" class="link-button setting-reset" data-reset="${setting.key}">${setting.type.startsWith('secret') ? 'Remove saved value' : 'Use default'}</button>` : ''}</div>
        </div>
      </div>`).join('')}
      <div class="form-actions"><button type="submit" class="primary-button">Save ${escapeHtml(title.toLowerCase())}</button>${group === 'notifications' ? '<button type="button" class="secondary-button webhook-test">Send test message</button>' : ''}${group === 'storage' ? '<button type="button" class="secondary-button snapshot-cleanup" title="Apply the snapshot limits to every repository now instead of at its next snapshot">Clean up now</button>' : ''}<span class="save-status" role="status"></span></div>
    </form></section>`;
}

function changedSettings(form) {
  const values = {};
  for (const input of form.querySelectorAll('input[data-key], select[data-key], textarea[data-key]')) {
    const setting = state.admin.settings.settings.find(item => item.key === input.dataset.key);
    if (setting.type === 'bool') { if (input.checked !== setting.value) values[setting.key] = input.checked; }
    else if (setting.type.startsWith('secret')) { if (input.value.trim()) values[setting.key] = input.value.trim(); }
    else if (String(input.value).trim() !== String(setting.value)) values[setting.key] = input.value.trim();
  }
  return values;
}

function flash(form, text, isError) {
  const status = form.querySelector('.save-status');
  if (!status) return notice(text, isError ? 'error' : 'success');
  status.textContent = text;
  status.classList.toggle('error-text', Boolean(isError));
}

async function adminSubmit(event) {
  const form = event.target;
  event.preventDefault();
  try {
    if (form.id === 'admin-login') {
      await send(`${state.adminPath}/api/login`, 'POST', { password: $('#admin-password').value });
      await loadSite();
      await loadRepos();
      return renderAdmin();
    }
    if (form.matches('.settings-form')) {
      const values = changedSettings(form);
      if (!Object.keys(values).length) return flash(form, 'No changes to save.');
      state.admin.settings = await send(`${state.adminPath}/api/config`, 'POST', { values });
      state.admin.overview = await request(`${state.adminPath}/api/overview`);
      renderAdminSection();
      flash($(`.settings-form[data-group="${form.dataset.group}"]`), 'Saved.');
      return;
    }
    if (form.id === 'admin-path-form') {
      const value = $('#admin-path-input').value.trim();
      if (value === state.admin.settings.adminPath) return flash(form, 'That is already the address.');
      if (!confirm(`Move the admin page to ${value}? The current address stops working right away.`)) return;
      const result = await send(`${state.adminPath}/api/config`, 'POST', { values: { ADMIN_PATH: value } });
      location.href = result.adminPath;
      return;
    }
    if (form.id === 'admin-password-form') {
      if ($('#pw-new').value !== $('#pw-confirm').value) return flash(form, 'The new passwords do not match.', true);
      state.admin.settings = await send(`${state.adminPath}/api/password`, 'POST', { current: $('#pw-current').value, password: $('#pw-new').value });
      form.reset();
      flash(form, 'Password changed. Other signed-in sessions were signed out.');
    }
  } catch (error) {
    if (form.querySelector('.save-status')) flash(form, error.message, true);
    else showError(error);
  }
}

async function adminAction(event) {
  const target = event.target;
  const section = target.closest('[data-section]');
  if (section) { state.adminSection = section.dataset.section; return renderAdminSection(); }
  const row = target.closest('tr[data-owner]');
  const repoPath = row ? `${state.adminPath}/api/repos/${encodeURIComponent(row.dataset.owner)}/${encodeURIComponent(row.dataset.repo)}` : null;
  const refresh = async () => { state.admin.overview = await request(`${state.adminPath}/api/overview`); renderAdminSection(); };
  if (target.id === 'admin-retry') return renderAdmin();
  if (target.id === 'admin-logout') { await send(`${state.adminPath}/api/logout`, 'POST'); await loadSite(); await loadRepos(); return renderAdmin(); }
  if (target.id === 'admin-submissions') { await send(`${state.adminPath}/api/settings`, 'POST', { submissionsOpen: target.checked }); return refresh(); }
  const reset = target.closest('.setting-reset');
  if (reset) {
    const form = reset.closest('form');
    state.admin.settings = await send(`${state.adminPath}/api/config`, 'POST', { values: { [reset.dataset.reset]: null } });
    renderAdminSection();
    flash($(`.settings-form[data-group="${form.dataset.group}"]`), 'Reset.');
    return;
  }
  if (row && target.matches('.admin-visibility')) {
    let takedownReason;
    if (target.value === 'takedown') {
      takedownReason = prompt('Reason for the takedown (kept for your records):', '');
      if (takedownReason === null) return refresh();
    }
    await send(repoPath, 'POST', { visibility: target.value, takedownReason });
    await loadRepos();
    return refresh();
  }
  if (row && target.matches('.admin-locked')) { await send(repoPath, 'POST', { locked: target.checked }); return refresh(); }
  if (target.matches('.webhook-test')) {
    const form = target.closest('form');
    try { await send(`${state.adminPath}/api/webhook-test`, 'POST'); flash(form, 'Test message sent.'); }
    catch (error) { flash(form, error.message, true); }
    return;
  }
  if (row && target.closest('.admin-toggle')) {
    const key = `${row.dataset.owner}/${row.dataset.repo}`;
    const open = state.adminOpenRepos || (state.adminOpenRepos = new Set());
    const opening = !open.has(key);
    if (opening) open.add(key); else open.delete(key);
    const button = target.closest('.admin-toggle');
    button.setAttribute('aria-expanded', String(opening));
    row.classList.toggle('open', opening);
    const panel = $(`#${button.getAttribute('aria-controls')}`);
    panel.hidden = !opening;
    if (opening) loadSnapshotList(panel).catch(showError);
    return;
  }
  if (row && target.matches('.admin-snapshot-delete')) {
    const when = target.dataset.when;
    if (!confirm(`Delete the snapshot of ${row.dataset.owner}/${row.dataset.repo} from ${when}? This cannot be undone.`)) return;
    target.disabled = true;
    await send(`${repoPath}/snapshots/${target.dataset.version}`, 'DELETE');
    await loadSnapshotList(row, true);
    state.admin.overview = await request(`${state.adminPath}/api/overview`);
    return;
  }
  if (target.matches('.snapshot-cleanup')) {
    const form = target.closest('form');
    const preview = await request(`${state.adminPath}/api/cleanup`);
    if (!preview.snapshots) return flash(form, 'Nothing to clean up: every repository is within its limit.');
    if (!confirm(`Delete ${preview.snapshots} old ${preview.snapshots === 1 ? 'snapshot' : 'snapshots'} from ${preview.repositories} ${preview.repositories === 1 ? 'repository' : 'repositories'} now? This cannot be undone.`)) return;
    target.disabled = true;
    target.textContent = 'Cleaning up…';
    try {
      const result = await send(`${state.adminPath}/api/cleanup`, 'POST');
      flash(form, `Deleted ${result.snapshots} ${result.snapshots === 1 ? 'snapshot' : 'snapshots'} from ${result.repositories} ${result.repositories === 1 ? 'repository' : 'repositories'} and freed ${formatBytes(result.freedBytes)}.`);
      state.admin.overview = await request(`${state.adminPath}/api/overview`);
    } finally { target.disabled = false; target.textContent = 'Clean up now'; }
    return;
  }
  if (row && target.matches('.admin-option')) {
    const options = rowOptions(row);
    await send(repoPath, 'POST', { options });
    const repo = state.admin.overview.repos.find(item => item.owner === row.dataset.owner && item.repo === row.dataset.repo);
    if (repo) repo.statusOptions = { ...repo.statusOptions, ...options };
    const summary = optionSummary(options);
    const mainRow = row.previousElementSibling;
    let line = mainRow?.querySelector('.repo-summary');
    if (summary && !line && mainRow) { line = document.createElement('div'); line.className = 'muted small repo-summary'; mainRow.querySelector('td').append(line); }
    if (line) { if (summary) line.innerHTML = summary; else line.remove(); }
    const note = row.querySelector('.options-status');
    note.textContent = 'Saved. Use Check now to build a snapshot with these options.';
    note.classList.add('saved');
    return;
  }
  if (row && target.matches('.admin-check')) {
    target.disabled = true;
    target.textContent = 'Checking…';
    const repo = state.admin.overview.repos.find(item => item.owner === row.dataset.owner && item.repo === row.dataset.repo);
    await request('/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: repo.url }) });
    state.adminSection = 'activity';
    return renderAdminSection();
  }
  if (row && target.matches('.admin-delete')) {
    if (!confirm(`Permanently delete ${row.dataset.owner}/${row.dataset.repo} and all of its snapshots? This cannot be undone.`)) return;
    await send(repoPath, 'DELETE');
    await loadRepos();
    return refresh();
  }
  const item = target.closest('.request');
  if (item && target.matches('.request-resolve')) { await send(`${state.adminPath}/api/requests/${item.dataset.id}`, 'POST', { resolved: !item.classList.contains('resolved') }); return renderAdmin(); }
  if (item && target.matches('.request-delete')) {
    if (!confirm('Delete this removal request?')) return;
    await send(`${state.adminPath}/api/requests/${item.dataset.id}`, 'DELETE');
    return renderAdmin();
  }
}

function wikiLinks(text) {
  // GitHub wiki [[Page]] and [[Text|Page]] links become ordinary Markdown links to wiki pages.
  return String(text).replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (match, first, second) => {
    const label = second ? first : first;
    const page = (second || first).trim();
    return `[${label.trim()}](#wiki:${encodeURIComponent(page.replace(/ /g, '-'))})`;
  });
}

function renderWikiMarkdown(text, repo) {
  const template = document.createElement('template');
  template.innerHTML = markdown(wikiLinks(text), repo, '');
  for (const link of template.content.querySelectorAll('a.cached-file-link')) {
    const target = new URL(link.getAttribute('href'), location.origin).searchParams.get('file') || '';
    link.classList.remove('cached-file-link');
    link.classList.add('wiki-ref');
    link.setAttribute('title', target.replace(/\.(md|markdown)$/i, ''));
    link.setAttribute('href', '#');
  }
  return template.innerHTML;
}

async function showWiki(page = '') {
  const repo = state.repo;
  const panel = $('#panel-wiki');
  panel.innerHTML = '<p class="panel-message">Loading wiki…</p>';
  const data = await request(snapshotUrl(repo, 'wiki', page ? { page } : {}));
  if (state.repo !== repo) return;
  if (!data.available) {
    panel.innerHTML = `<div class="panel-heading"><span>📖 &nbsp; Wiki</span></div><p class="panel-message${repo.wiki?.error ? ' error-text' : ''}">${escapeHtml(repo.wiki?.error || 'This snapshot has no wiki. Either the repository has none, or wiki caching was off when it was saved.')}</p>`;
    return;
  }
  const current = data.page;
  const body = !current ? '<p class="panel-message">The wiki has no pages.</p>'
    : current.tooLarge ? '<p class="panel-message">This page is too large to show.</p>'
      : current.format === 'markdown' ? `<div class="markdown">${renderWikiMarkdown(current.content, repo)}</div>` : codeLines(current.content, current.path);
  panel.innerHTML = `<div class="panel-heading"><span>📖 &nbsp; ${escapeHtml(current ? current.name : 'Wiki')}</span><span>${data.pages.length} ${data.pages.length === 1 ? 'PAGE' : 'PAGES'}</span></div>
    <div class="wiki-layout"><article class="wiki-page">${body}</article>
      <nav class="wiki-nav" aria-label="Wiki pages">${data.sidebar ? `<div class="markdown wiki-sidebar">${renderWikiMarkdown(data.sidebar, repo)}</div>` : ''}<div class="wiki-pages-title">Pages</div>${data.pages.map(item => `<button type="button" class="wiki-link${current && item.path === current.path ? ' active' : ''}" data-wiki="${escapeHtml(item.path)}">${escapeHtml(item.name)}</button>`).join('')}</nav>
    </div>`;
}

// Simple 16px line icons in the spirit of GitHub's, drawn with currentColor so CSS sets the colour.
const ICONS = {
  book: '<path d="M1.75 2.75h4a2.25 2.25 0 0 1 2.25 2.25v8.5a1.5 1.5 0 0 0-1.5-1.5H1.75zM14.25 2.75h-4A2.25 2.25 0 0 0 8 5v8.5a1.5 1.5 0 0 1 1.5-1.5h4.75z"/>',
  code: '<path d="M5.5 4 1.75 8l3.75 4M10.5 4l3.75 4-3.75 4"/>',
  'issue-open': '<circle cx="8" cy="8" r="6.25"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/>',
  'issue-closed': '<circle cx="8" cy="8" r="6.25"/><path d="M5.5 8.1 7.2 9.8 10.6 6.3"/>',
  pr: '<circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="12.5" r="1.75"/><path d="M4.5 5.25v5.5M11.5 10.75V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>',
  'pr-closed': '<circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="12.5" r="1.75"/><path d="M4.5 5.25v5.5M11.5 10.75V8.5M10 2.5l3 3M13 2.5l-3 3"/>',
  merged: '<circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="8.5" r="1.75"/><path d="M4.5 5.25v5.5M4.5 5.25c0 2.25 2 3.25 5.25 3.25"/>',
  check: '<path d="M2.75 8.5 6 11.75l7.25-7.5"/>',
  commit: '<circle cx="8" cy="8" r="2.5"/><path d="M1.25 8H5.5M10.5 8h4.25"/>',
  tag: '<path d="M1.75 2.75v4.5l7 7 5.5-5.5-7-7h-4.5a1 1 0 0 0-1 1z"/><circle cx="4.75" cy="5" r=".9" fill="currentColor"/>',
  wiki: '<path d="M3 1.75h7.5l2.5 2.5v10H3zM5.5 6h5M5.5 8.75h5M5.5 11.5h3"/>',
  compare: '<path d="M1.75 5h9.5M8.5 2.25 11.25 5 8.5 7.75M14.25 11h-9.5M7.5 8.25 4.75 11l2.75 2.75"/>',
  comment: '<path d="M2 3.25A1.25 1.25 0 0 1 3.25 2h9.5A1.25 1.25 0 0 1 14 3.25v6.5A1.25 1.25 0 0 1 12.75 11H8l-3.25 3v-3h-1.5A1.25 1.25 0 0 1 2 9.75z"/>'
};

function icon(name) {
  return `<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
}

function issueState(item) {
  if (item.isPullRequest) return item.merged ? ['merged', 'Merged', 'merged'] : item.state === 'open' ? ['open', 'Open', 'pr'] : ['declined', 'Closed', 'pr-closed'];
  return item.state === 'open' ? ['open', 'Open', 'issue-open'] : ['closed', 'Closed', 'issue-closed'];
}

function updateIssueCounts(counts) {
  const show = value => value ? value.toLocaleString() : '';
  $('#issue-count').textContent = show(counts?.openIssues);
  $('#pull-count').textContent = show(counts?.openPulls);
}

function issueSubline(item) {
  const by = escapeHtml(item.user);
  if (item.isPullRequest && item.merged) return `#${item.number} by ${by} was merged ${escapeHtml(timeAgo(item.closedAt || item.updatedAt))}`;
  if (item.state !== 'open') return `#${item.number} by ${by} was closed ${escapeHtml(timeAgo(item.closedAt || item.updatedAt))}`;
  return `#${item.number} opened ${escapeHtml(timeAgo(item.createdAt))} by ${by}`;
}

function labelChips(labels) {
  return labels.map(label => `<span class="issue-label" data-color="${escapeHtml(label.color)}">${escapeHtml(label.name)}</span>`).join('');
}

function colorLabels(container) {
  // Label colours come from GitHub; set them through the CSSOM (inline style attributes are blocked by the page CSP).
  container.querySelectorAll('.issue-label[data-color]').forEach(chip => {
    const color = chip.dataset.color;
    if (!/^[0-9a-f]{6}$/i.test(color)) return;
    chip.style.setProperty('--label', `#${color}`);
  });
}

async function showIssues(params = state.issueQuery || {}) {
  const repo = state.repo;
  const pulls = params.type === 'pr';
  params = { state: 'open', ...params, type: pulls ? 'pr' : 'issue' };
  state.issueQuery = params;
  const noun = pulls ? 'pull requests' : 'issues';
  const panel = $('#panel-issues');
  if (!panel.querySelector('.issue-toolbar') || panel.dataset.type !== params.type) panel.innerHTML = `<p class="panel-message">Loading ${noun}…</p>`;
  panel.dataset.type = params.type;
  const data = await request(snapshotUrl(repo, 'issues', Object.fromEntries(Object.entries(params).filter(([, value]) => value))));
  if (state.repo !== repo || state.issueQuery !== params) return;
  if (!data.available) {
    panel.innerHTML = `<div class="panel-heading"><span>${icon(pulls ? 'pr' : 'issue-open')} &nbsp; ${pulls ? 'Pull requests' : 'Issues'}</span></div><p class="panel-message${repo.issues?.error ? ' error-text' : ''}">${escapeHtml(repo.issues?.error || 'Issues and pull requests were not cached for this snapshot. An admin can turn on issue caching for this repository.')}</p>`;
    return;
  }
  updateIssueCounts(data.counts);
  const shown = data.shown || { open: data.counts.open, closed: data.counts.closed };
  const rows = data.issues.map(item => {
    const [kind, label, iconName] = issueState(item);
    return `<button type="button" class="issue-row" data-number="${item.number}"><span class="issue-icon state-${kind}" title="${label}">${icon(iconName)}</span>
      <span class="issue-main"><span class="issue-title">${escapeHtml(item.title)}</span>${labelChips(item.labels)}<span class="issue-sub">${issueSubline(item)}</span></span>
      <span class="issue-comments">${item.commentCount ? `${icon('comment')} ${item.commentCount}` : ''}</span></button>`;
  }).join('');
  const pages = Math.ceil(data.total / data.pageSize);
  const stateButton = (value, iconName, count, label) => `<button type="button" class="issue-state-switch${params.state === value ? ' active' : ''}" data-state="${value}" aria-pressed="${params.state === value}">${icon(iconName)} ${count.toLocaleString()} ${label}</button>`;
  const empty = params.q ? `No ${noun} match your search.` : `No ${params.state === 'open' ? 'open' : 'closed'} ${noun} in this snapshot.`;
  panel.innerHTML = `<div class="issue-toolbar"><form class="issue-search" role="search"><input type="search" name="q" placeholder="Search ${noun} by title, #number or author" value="${escapeHtml(params.q || '')}" aria-label="Search ${noun}"></form></div>
    <div class="issue-box-header">
      ${stateButton('open', pulls ? 'pr' : 'issue-open', shown.open, 'Open')}
      ${stateButton('closed', 'check', shown.closed, 'Closed')}
    </div>
    ${repo.issues?.warning ? `<p class="panel-message muted small">${escapeHtml(repo.issues.warning)}</p>` : ''}
    <div class="issue-list">${rows || `<p class="panel-message">${empty}</p>`}</div>
    ${pages > 1 ? `<div class="pager">${data.page > 1 ? `<button type="button" class="tool-button issue-page" data-page="${data.page - 1}">← Previous</button>` : ''}<span class="muted">Page ${data.page} of ${pages}</span>${data.page < pages ? `<button type="button" class="tool-button issue-page" data-page="${data.page + 1}">Next →</button>` : ''}</div>` : ''}`;
  colorLabels(panel);
}

async function showIssue(number) {
  const repo = state.repo;
  const panel = $('#panel-issues');
  panel.innerHTML = '<p class="panel-message">Loading…</p>';
  const { issue } = await request(snapshotUrl(repo, 'issues', { number: String(number) }));
  if (state.repo !== repo) return;
  const [kind, label, iconName] = issueState(issue);
  const comment = (user, at, body, first) => `<article class="issue-comment${first ? ' first' : ''}"><header><strong>${escapeHtml(user)}</strong> <span class="muted">commented ${escapeHtml(dateTime(at))}</span></header><div class="markdown">${body.trim() ? markdown(body, repo) : '<p class="muted">No description provided.</p>'}</div></article>`;
  panel.innerHTML = `<div class="issue-detail">
      <button type="button" class="link-button issue-back">← All ${issue.isPullRequest ? 'pull requests' : 'issues'}</button>
      <h2 class="issue-heading">${escapeHtml(issue.title)} <span class="muted">#${issue.number}</span></h2>
      <div class="issue-meta"><span class="issue-state state-${kind}">${icon(iconName)} ${label}</span> <span class="muted">${escapeHtml(issue.user)} opened this ${escapeHtml(date(issue.createdAt))}${issue.closedAt ? ` · closed ${escapeHtml(date(issue.closedAt))}` : ''} · ${issue.comments.length} ${issue.comments.length === 1 ? 'comment' : 'comments'}${issue.commentCount > issue.comments.length ? ` (${issue.commentCount - issue.comments.length} not cached)` : ''}</span> ${labelChips(issue.labels)}</div>
      ${comment(issue.user, issue.createdAt, issue.body, true)}
      ${issue.comments.map(item => comment(item.user, item.createdAt, item.body, false)).join('')}
      ${repo.url ? `<p class="muted small">Archived copy. Original: <a href="${escapeHtml(`${repo.url}/${issue.isPullRequest ? 'pull' : 'issues'}/${issue.number}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(`${repo.url}/${issue.isPullRequest ? 'pull' : 'issues'}/${issue.number}`)}</a></p>` : ''}
    </div>`;
  colorLabels(panel);
}

function renderReleases() {
  const repo = state.repo;
  $('#panel-releases').innerHTML = repo.releases.length ? repo.releases.map((release, index) => `
    <article class="release">
      <div class="release-top"><div><div class="release-label">${index === 0 ? 'LATEST RELEASE' : 'RELEASE'} ${release.prerelease ? ' · PRE-RELEASE' : ''}</div><h3>${escapeHtml(release.name || release.tag)}</h3><span class="release-tag">⑂ ${escapeHtml(release.tag)}</span></div><span class="release-date">${date(release.publishedAt)}</span></div>
      <div class="markdown release-body">${markdown(release.body)}</div>
      <div class="assets-title">CACHED DOWNLOADS <span>${release.downloads.length}</span></div>
      ${Number.isSafeInteger(release.omittedAssets) && release.omittedAssets > 0 ? `<p class="panel-message">${release.omittedAssets} older ${release.omittedAssets === 1 ? 'asset was' : 'assets were'} omitted by the asset limit.</p>` : ''}
      <div class="assets">${release.downloads.map(item => `<a href="${escapeHtml(snapshotUrl(repo, 'download', { id: item.id }))}"><span>↓ &nbsp; ${escapeHtml(item.name)}</span><span>${size(item.size)}</span></a>`).join('')}</div>
    </article>`).join('') : '<div class="panel-message">This repository has no published releases.</div>';
}

function showError(error) { notice(error.message, 'error'); }
function cacheProgress(job) {
  const lines = [job.message];
  if (job.progress) {
    const { fileName, fileNumber, fileCount, bytesDownloaded, totalBytes, completedBytes } = job.progress;
    lines.push(`Download ${fileNumber} of ${fileCount}: ${fileName}`);
    lines.push(`${size(bytesDownloaded)}${totalBytes !== null ? ` / ${size(totalBytes)}` : ''} downloaded · ${size(completedBytes)} in completed downloads`);
  }
  return lines.join('\n');
}
async function cache(url, options = {}) {
  if (state.busy) return;
  state.busy = true;
  $('#cache-button').disabled = true;
  $('#refresh-button').disabled = true;
  try {
    notice('Preparing cache…', 'progress');
    let job = await request('/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, ...options }) });
    while (job.status === 'running') {
      notice(cacheProgress(job), 'progress');
      await new Promise(resolve => setTimeout(resolve, 1000));
      job = await request(`/api/jobs/${job.id}`);
    }
    if (job.status !== 'complete') throw new Error(job.message);
    await loadRepos();
    await navigate(`/repo/${encodeURIComponent(job.result.owner)}/${encodeURIComponent(job.result.repo)}`);
    $('#repo-url').value = '';
    notice(job.changed ? 'New snapshot saved. Earlier snapshots are preserved.' : 'Already up to date. Earlier snapshots are preserved.', 'success');
  } finally {
    state.busy = false;
    $('#cache-button').disabled = false;
    $('#refresh-button').disabled = false;
  }
}

$('#repo-url').addEventListener('input', updateUrlHint);
$('#random-repo').addEventListener('click', () => {
  const pick = state.repos[Math.floor(Math.random() * state.repos.length)];
  if (pick) navigate(`/repo/${encodeURIComponent(pick.owner)}/${encodeURIComponent(pick.repo)}`).then(() => scrollTo(0, 0)).catch(showError);
});
$('#cache-form').addEventListener('submit', event => {
  event.preventDefault();
  const full = githubRepoFrom($('#repo-url').value);
  cache(full ? `https://github.com/${full}` : $('#repo-url').value.trim(), { fullHistory: $('#opt-full-history').checked, allRefs: $('#opt-all-refs').checked }).catch(showError);
});
$('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  state.search = $('#repo-search').value;
  navigate(exploreUrl(), location.pathname === '/explore').catch(showError);
});
$('#repo-search').addEventListener('input', event => {
  state.search = event.target.value;
  navigate(exploreUrl(), location.pathname === '/explore').catch(showError);
});
$('#repo-sort').addEventListener('change', event => { state.sort = event.target.value; navigate(exploreUrl()).catch(showError); });
$('#filter-language').addEventListener('change', event => { state.language = event.target.value; navigate(exploreUrl(), true).catch(showError); });
$('#filter-status').addEventListener('change', event => { state.status = event.target.value; navigate(exploreUrl(), true).catch(showError); });
$('#repo-per-page')?.addEventListener('change', event => {
  state.perPage = Number(event.target.value);
  try { localStorage.setItem('raxcache-per-page', String(state.perPage)); } catch { /* private mode */ }
  navigate(exploreUrl(), true).catch(showError);
});
$('#repo-list').addEventListener('click', event => {
  const link = event.target.closest('.pager a[data-page]');
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
  event.preventDefault();
  navigate(link.getAttribute('href')).then(() => {
    $('.results-heading')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }).catch(showError);
});
document.querySelectorAll('.mode-switch .mode').forEach(button => button.addEventListener('click', () => {
  state.mode = button.dataset.mode;
  navigate(exploreUrl(), true).catch(showError);
}));
$('#code-search-form').addEventListener('submit', event => {
  event.preventDefault();
  const query = $('#code-search-input').value.trim();
  if (query.length < 2) { notice('Search for at least 2 characters.', 'error'); return; }
  state.codeQuery = query;
  navigate(exploreUrl()).catch(showError);
});
document.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link || !link.matches('.brand, [data-nav], .explore-link, .repo-card a, .legal-link, .cached-file-link') || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(link.getAttribute('href')).catch(showError);
});
window.addEventListener('popstate', () => showRoute().catch(showError));
$('#refresh-button').addEventListener('click', () => cache(state.repo.url).catch(showError));
$('#snapshot-select').addEventListener('change', async event => {
  try {
    const repo = state.repo;
    const version = event.target.value;
    const item = version ? { ...await request(`${base(repo)}?version=${encodeURIComponent(version)}`), version } :
      state.repos.find(entry => entry.owner === repo.owner && entry.repo === repo.repo);
    if (item) await openRepo(item);
  } catch (error) { showError(error); }
});
document.querySelectorAll('.tab').forEach(button => {
  if (button.dataset.icon) button.insertAdjacentHTML('afterbegin', icon(button.dataset.icon));
  button.addEventListener('click', () => selectTab(button.dataset.tab));
});
function closePopovers(except) {
  document.querySelectorAll('.code-popover, .ref-popover').forEach(popover => {
    if (popover === except) return;
    popover.hidden = true;
    popover.previousElementSibling?.setAttribute('aria-expanded', 'false');
  });
}

function togglePopover(button) {
  const popover = button.nextElementSibling;
  closePopovers(popover);
  popover.hidden = !popover.hidden;
  button.setAttribute('aria-expanded', String(!popover.hidden));
  return popover;
}

function copyText(text, button, label) {
  const done = () => { const old = label || button.textContent; button.textContent = '✓ Copied'; setTimeout(() => { button.textContent = old; }, 1500); };
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(done, () => prompt('Copy this link:', text));
  prompt('Copy this link:', text);
}

$('#panel-files').addEventListener('click', event => {
  const target = event.target;
  const codeButton = target.closest('.code-button');
  if (codeButton) {
    const popover = togglePopover(codeButton);
    if (!popover.hidden) popover.querySelector('input').select();
    return;
  }
  const refButton = target.closest('.ref-button');
  if (refButton) {
    const popover = togglePopover(refButton);
    if (!popover.hidden) fillRefMenu(popover).catch(error => { popover.innerHTML = `<p class="ref-empty">${escapeHtml(error.message)}</p>`; });
    return;
  }
  const refItem = target.closest('.ref-item');
  if (refItem) { closePopovers(); setRef(refItem.dataset.ref); return; }
  const copy = target.closest('.copy-button');
  if (copy) {
    const input = copy.previousElementSibling;
    const done = () => { copy.textContent = '✓'; setTimeout(() => { copy.textContent = '⧉'; }, 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(copy.dataset.copy).then(done, () => { input.select(); document.execCommand('copy'); done(); });
    else { input.select(); document.execCommand('copy'); done(); }
    return;
  }
  if (target.closest('.code-popover-item')) { closePopovers(); return; }
  if (target.closest('.goto-button')) { openFinder(); return; }
  if (target.closest('.commits-link')) { selectTab('commits'); return; }
  const permalink = target.closest('.permalink-button');
  if (permalink) {
    const range = [...$('#panel-files').querySelectorAll('.code-lines tr.selected')].map(row => Number(row.id.slice(1)));
    const hash = range.length ? `#L${range[0]}${range.length > 1 ? `-L${range[range.length - 1]}` : ''}` : '';
    copyText(location.origin + fileUrl(state.repo, state.filePath, { pinned: true, hash }), permalink, 'Copy permalink');
    return;
  }
  const view = target.closest('.view-toggle button');
  if (view) { state.markdownView = view.dataset.view; showFiles(state.filePath).catch(showError); return; }
  const lineNumber = target.closest('.code-lines .line-number');
  if (lineNumber) {
    const line = Number(lineNumber.dataset.line);
    const range = event.shiftKey && state.lineAnchor ? [Math.min(state.lineAnchor, line), Math.max(state.lineAnchor, line)] : [line, line];
    if (!event.shiftKey) state.lineAnchor = line;
    applyLineSelection($('#panel-files'), range, false);
    updateFileUrl(state.filePath, `#L${range[0]}${range[1] !== range[0] ? `-L${range[1]}` : ''}`);
    return;
  }
  const searchLine = target.closest('.search-line');
  if (searchLine) { showFiles(searchLine.dataset.path, `#L${searchLine.dataset.line}`).catch(showError); return; }
  const button = target.closest('[data-path]');
  if (button) showFiles(button.dataset.path, '').catch(showError);
});

$('#panel-files').addEventListener('submit', event => {
  if (!event.target.matches('.code-search')) return;
  event.preventDefault();
  const query = event.target.querySelector('input').value.trim();
  if (query.length < 2) { notice('Search for at least 2 characters.', 'error'); return; }
  showSearch(query).catch(showError);
});

$('#panel-commits').addEventListener('click', event => {
  const more = event.target.closest('.load-more');
  if (more) { more.disabled = true; showCommits(Number(more.dataset.skip)).catch(showError); return; }
  const browse = event.target.closest('.browse-commit');
  if (browse) {
    state.ref = browse.dataset.sha;
    state.tree = null;
    state.filePath = '';
    selectTab('files');
  }
});

$('#panel-wiki').addEventListener('click', event => {
  const link = event.target.closest('[data-wiki], a.wiki-ref');
  if (!link) return;
  event.preventDefault();
  showWiki(link.dataset.wiki || link.getAttribute('title') || '').catch(showError);
  $('#panel-wiki').scrollIntoView({ block: 'start' });
});
$('#panel-issues').addEventListener('click', event => {
  const row = event.target.closest('.issue-row');
  if (row) { showIssue(Number(row.dataset.number)).catch(showError); return; }
  if (event.target.closest('.issue-back')) { showIssues(state.issueQuery).catch(showError); return; }
  const page = event.target.closest('.issue-page');
  if (page) { showIssues({ ...state.issueQuery, page: page.dataset.page }).catch(showError); return; }
  const switcher = event.target.closest('.issue-state-switch');
  if (switcher) showIssues({ ...state.issueQuery, state: switcher.dataset.state, page: '' }).catch(showError);
});
$('#panel-issues').addEventListener('change', event => {
  if (!event.target.matches('.issue-filter')) return;
  showIssues({ ...state.issueQuery, [event.target.dataset.filter]: event.target.value, page: '' }).catch(showError);
});
$('#panel-issues').addEventListener('submit', event => {
  if (!event.target.matches('.issue-search')) return;
  event.preventDefault();
  showIssues({ ...state.issueQuery, q: event.target.querySelector('input').value.trim(), page: '' }).catch(showError);
});
$('#panel-compare').addEventListener('change', event => {
  if (!event.target.matches('.compare-from, .compare-to')) return;
  const panel = $('#panel-compare');
  showCompare(panel.querySelector('.compare-from').value, panel.querySelector('.compare-to').value).catch(showError);
});
$('#panel-compare').addEventListener('click', event => {
  const button = event.target.closest('.compare-file-name');
  if (button) toggleDiff(button);
});

$('#finder-input').addEventListener('input', renderFinder);
$('#finder-input').addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const items = $('#finder-results').querySelectorAll('.finder-item');
    if (!items.length) return;
    items[finder.index]?.classList.remove('active');
    finder.index = (finder.index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[finder.index].classList.add('active');
    items[finder.index].scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter') { event.preventDefault(); pickFinder(finder.index); }
});
$('#finder-results').addEventListener('click', event => {
  const item = event.target.closest('.finder-item');
  if (item) pickFinder(Number(item.dataset.index));
});
$('#finder').addEventListener('click', event => { if (event.target === $('#finder')) closeFinder(); });

document.addEventListener('click', event => {
  if (!event.target.closest('.code-menu, .ref-menu')) closePopovers();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!$('#finder').hidden) { closeFinder(); return; }
    const popover = document.querySelector('.code-popover:not([hidden]), .ref-popover:not([hidden])');
    if (!popover) return;
    closePopovers();
    popover.previousElementSibling.focus();
    return;
  }
  const typing = event.target.closest('input, textarea, select, [contenteditable]');
  if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 't' || event.key === 'T') && state.repo && !$('#workspace').hidden && $('#finder').hidden) {
    event.preventDefault();
    openFinder();
  }
});

$('#takedown-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  try {
    await send('/api/takedown-requests', 'POST', { repository: $('#takedown-repo').value, reason: $('#takedown-reason').value, contact: $('#takedown-contact').value });
    event.target.reset();
    notice('Your removal request was sent. The archive operator will review it.', 'success');
    window.scrollTo(0, 0);
  } catch (error) { showError(error); }
  finally { button.disabled = false; }
});

$('#admin-view').addEventListener('submit', event => { adminSubmit(event); });
$('#admin-view').addEventListener('click', event => {
  if (event.target.closest('button') && !event.target.closest('button[type="submit"]')) adminAction(event).catch(error => { showError(error); renderAdmin().catch(() => {}); });
});
$('#admin-view').addEventListener('input', event => {
  if (!event.target.matches('.admin-repo-filter')) return;
  const term = event.target.value.trim().toLowerCase();
  document.querySelectorAll('.repo-row').forEach(row => {
    const match = !term || `${row.dataset.owner}/${row.dataset.repo}`.toLowerCase().includes(term);
    row.hidden = !match;
    const options = row.nextElementSibling;
    if (options?.classList.contains('repo-options')) options.hidden = !match || !row.classList.contains('open');
  });
});
$('#admin-view').addEventListener('change', event => {
  if (event.target.matches('.admin-visibility, .admin-locked, .admin-option, #admin-submissions')) adminAction(event).catch(error => { showError(error); renderAdmin().catch(() => {}); });
});

$('#ssr-content')?.remove?.();
// Give the sticky header a shadow once the page scrolls.
window.addEventListener('scroll', () => { $('.topbar')?.classList?.toggle('scrolled', window.scrollY > 4); }, { passive: true });
loadSite().catch(() => {});
const pageKind = $('meta[name="raxcache-page"]')?.content;
if (pageKind === 'admin') state.adminPath = location.pathname;
const onAdminPage = () => Boolean(state.adminPath && location.pathname === state.adminPath);
if (location.pathname === '/legal' || onAdminPage()) showRoute().catch(showError);
loadRepos().then(() => (onAdminPage() ? null : showRoute())).catch(showError);
setInterval(async () => {
  if (state.busy) return;
  try {
    const selected = state.repo;
    await loadRepos();
    if (state.repo !== selected) return;
    if (!selected) return;
    const latest = state.repos.find(item => item.owner === selected.owner && item.repo === selected.repo);
    if (latest && !selected.version && (latest.cachedAt !== selected.cachedAt || latest.stars !== selected.stars || latest.githubUpdatedAt !== selected.githubUpdatedAt)) {
      await openRepo(latest);
      if (latest.cachedAt !== selected.cachedAt) notice('A new snapshot was saved. Earlier snapshots are available in the snapshot menu.', 'success');
    } else await Promise.all([loadSnapshotControls(selected), loadIntegrity(selected)]);
  } catch (error) { showError(error); }
}, 30000);
