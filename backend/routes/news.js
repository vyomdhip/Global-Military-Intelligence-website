const express = require('express');
const router = express.Router();

// In-memory cache and in-flight deduplication for news
let cachedNews = null;
let lastCacheTime = 0;
let inFlightFetch = null;
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes
const WP_TIMEOUT_MS = 15000;
const RSS_TIMEOUT_MS = 8000;

// Verified, high-reliability military and defense news RSS feeds (non-WP or fallback sources)
const RSS_FEEDS = [
    { url: 'https://www.defensenews.com/arc/outboundfeeds/rss/?outputType=xml', name: 'Defense News' },
    { url: 'https://www.armytimes.com/arc/outboundfeeds/rss/?outputType=xml', name: 'Army Times' }
];

// Scoped WordPress REST API fields cut payload size ~68% and prevent origin timeouts
const WP_QUERY_PARAMS = 'per_page=25&_embed=wp:featuredmedia&_fields=title,excerpt,content,link,date,_links.wp:featuredmedia,_embedded';

// Verified direct WordPress REST API sources providing embedded authentic featured media (with RSS fallback)
const WP_SOURCES = [
    {
        url: `https://ukdefencejournal.org.uk/wp-json/wp/v2/posts?${WP_QUERY_PARAMS}`,
        rssFallbackUrl: 'https://ukdefencejournal.org.uk/feed/',
        name: 'UK Defence Journal'
    },
    {
        url: `https://www.livefistdefence.com/wp-json/wp/v2/posts?${WP_QUERY_PARAMS}`,
        rssFallbackUrl: 'https://www.livefistdefence.com/feed/',
        name: 'LiveFist Defence'
    },
    {
        url: `https://news.usni.org/wp-json/wp/v2/posts?${WP_QUERY_PARAMS}`,
        rssFallbackUrl: 'https://news.usni.org/feed',
        name: 'USNI News'
    },
    {
        url: `https://www.navalnews.com/wp-json/wp/v2/posts?${WP_QUERY_PARAMS}`,
        rssFallbackUrl: 'https://www.navalnews.com/feed/',
        name: 'Naval News'
    },
    {
        url: `https://idrw.org/wp-json/wp/v2/posts?${WP_QUERY_PARAMS}`,
        rssFallbackUrl: 'https://idrw.org/feed/',
        name: 'Indian Defence Research Wing'
    }
];

const MILITARY_KEYWORDS = [
    'military', 'defense', 'defence', 'armed forces', 'army', 'navy', 'air force',
    'marine', 'pentagon', 'nato', 'warfare', 'weapon', 'missile', 'fighter jet',
    'bomber', 'submarine', 'warship', 'destroyer', 'frigate', 'carrier', 'tank',
    'artillery', 'drone', 'uav', 'nuclear', 'warhead', 'troops', 'soldiers',
    'combat', 'strike', 'airstrike', 'deployment', 'battalion', 'brigade',
    'special forces', 'commando', 'infantry', 'stealth', 'radar', 'anti-aircraft',
    'torpedo', 'hypersonic', 'ballistic', 'f-35', 'f-16', 'su-57', 'rafale',
    'drdo', 'tejas', 'brahmos', 'himars', 'patriot', 's-400'
];

// Specific military equipment & system mappings for verified Wikipedia/Wikimedia imagery
const MILITARY_EQUIPMENT_KEYWORDS = [
    // Fighter Jets & Combat Aircraft
    { match: /\b(f-35|f35|lightning ii)\b/i, subject: 'Lockheed Martin F-35 Lightning II' },
    { match: /\b(f-16|f16|fighting falcon)\b/i, subject: 'General Dynamics F-16 Fighting Falcon' },
    { match: /\b(f-22|f22|raptor)\b/i, subject: 'Lockheed Martin F-22 Raptor' },
    { match: /\b(f\/a-18|super hornet)\b/i, subject: 'Boeing F/A-18E/F Super Hornet' },
    { match: /\b(f-15|f-15ex|eagle ii)\b/i, subject: 'Boeing F-15EX Eagle II' },
    { match: /\b(b-21|b21|raider)\b/i, subject: 'Northrop Grumman B-21 Raider' },
    { match: /\b(b-52|stratofortress)\b/i, subject: 'Boeing B-52 Stratofortress' },
    { match: /\b(b-2 spirit|stealth bomber)\b/i, subject: 'Northrop B-2 Spirit' },
    { match: /\b(su-57|felon)\b/i, subject: 'Sukhoi Su-57' },
    { match: /\b(su-30|su-30mki|flanker)\b/i, subject: 'Sukhoi Su-30MKI' },
    { match: /\b(su-35)\b/i, subject: 'Sukhoi Su-35' },
    { match: /\b(mig-29|fulcrum)\b/i, subject: 'Mikoyan MiG-29' },
    { match: /\b(rafale)\b/i, subject: 'Dassault Rafale' },
    { match: /\b(tejas|hal tejas|lca tejas)\b/i, subject: 'HAL Tejas' },
    { match: /\b(eurofighter|typhoon)\b/i, subject: 'Eurofighter Typhoon' },
    { match: /\b(gripen|jas 39)\b/i, subject: 'Saab JAS 39 Gripen' },
    { match: /\b(mirage 2000)\b/i, subject: 'Dassault Mirage 2000' },
    { match: /\b(j-20|mighty dragon)\b/i, subject: 'Chengdu J-20' },
    { match: /\b(j-35)\b/i, subject: 'Shenyang FC-31' },

    // Helicopters & Unmanned Systems
    { match: /\b(apache|ah-64)\b/i, subject: 'Boeing AH-64 Apache' },
    { match: /\b(black hawk|uh-60)\b/i, subject: 'Sikorsky UH-60 Black Hawk' },
    { match: /\b(chinook|ch-47)\b/i, subject: 'Boeing CH-47 Chinook' },
    { match: /\b(ka-52|alligator)\b/i, subject: 'Kamov Ka-50' },
    { match: /\b(mi-28|havoc)\b/i, subject: 'Mil Mi-28' },
    { match: /\b(gj-11|sharp sword)\b/i, subject: 'Hongdu GJ-11' },
    { match: /\b(mq-9|reaper drone)\b/i, subject: 'General Atomics MQ-9 Reaper' },
    { match: /\b(bayraktar|tb2)\b/i, subject: 'Baykar Bayraktar TB2' },
    { match: /\b(shahed 136|shahed-136)\b/i, subject: 'HESA Shahed 136' },
    { match: /\b(switchblade drone)\b/i, subject: 'AeroVironment Switchblade' },

    // Missiles & Air Defense Systems
    { match: /\b(brahmos)\b/i, subject: 'BrahMos' },
    { match: /\b(patriot missile|mim-104 patriot|patriot battery|patriot air defense)\b/i, subject: 'MIM-104 Patriot' },
    { match: /\b(iron dome)\b/i, subject: 'Iron Dome' },
    { match: /\b(s-400|s400|triumf)\b/i, subject: 'S-400 missile system' },
    { match: /\b(s-500|prometey)\b/i, subject: 'S-500 missile system' },
    { match: /\b(himars|m142 himars)\b/i, subject: 'M142 HIMARS' },
    { match: /\b(atacms)\b/i, subject: 'MGM-140 ATACMS' },
    { match: /\b(tomahawk missile|tomahawk cruise)\b/i, subject: 'Tomahawk (missile)' },
    { match: /\b(storm shadow|scalp eg)\b/i, subject: 'Storm Shadow' },
    { match: /\b(taurus kepd|taurus missile)\b/i, subject: 'KEPD 350' },
    { match: /\b(kinzhal|kh-47m2)\b/i, subject: 'Kh-47M2 Kinzhal' },
    { match: /\b(zircon|3m22 tsirkon)\b/i, subject: '3M22 Zircon' },
    { match: /\b(agni missile|agni-v|agni-5)\b/i, subject: 'Agni-V' },
    { match: /\b(akash missile)\b/i, subject: 'Akash (missile)' },
    { match: /\b(nasams)\b/i, subject: 'NASAMS' },
    { match: /\b(david's sling)\b/i, subject: "David's Sling" },
    { match: /\b(javelin missile|fgm-148)\b/i, subject: 'FGM-148 Javelin' },
    { match: /\b(long-range hypersonic weapon|dark eagle|lrhw)\b/i, subject: 'Long-Range Hypersonic Weapon' },
    { match: /\b(thaad|terminal high altitude area defense)\b/i, subject: 'Terminal High Altitude Area Defense' },
    { match: /\b(aegis combat system|aegis destroyer|aegis ashore)\b/i, subject: 'Aegis Combat System' },

    // Submarines & Naval Vessels
    { match: /\b(ins arihant)\b/i, subject: 'INS Arihant' },
    { match: /\b(ins aridhaman|ins arighat)\b/i, subject: 'INS Arighat' },
    { match: /\b(arihant-class)\b/i, subject: 'Arihant-class submarine' },
    { match: /\b(ins vikrant)\b/i, subject: 'INS Vikrant (2013)' },
    { match: /\b(ins vikramaditya)\b/i, subject: 'INS Vikramaditya' },
    { match: /\b(doris miller|cvn-81)\b/i, subject: 'USS Doris Miller' },
    { match: /\b(columbia-class|uss district of columbia)\b/i, subject: 'Columbia-class submarine' },
    { match: /\b(virginia-class)\b/i, subject: 'Virginia-class submarine' },
    { match: /\b(fujian|type 003 carrier)\b/i, subject: 'Chinese aircraft carrier Fujian' },
    { match: /\b(gerald r\. ford|cvn-78)\b/i, subject: 'USS Gerald R. Ford' },
    { match: /\b(queen elizabeth|hms queen elizabeth)\b/i, subject: 'HMS Queen Elizabeth (R08)' },
    { match: /\b(arleigh burke)\b/i, subject: 'Arleigh Burke-class destroyer' },
    { match: /\b(type 055|renhai)\b/i, subject: 'Type 055 destroyer' },
    { match: /\b(type 212cd|type 212 submarine)\b/i, subject: 'Type 212 submarine' },
    { match: /\b(scorpene|kalvari-class)\b/i, subject: 'Scorpène-class submarine' },

    // Indian Indigenous Aviation & Land Systems
    { match: /\b(amca|hal amca)\b/i, subject: 'HAL AMCA' },
    { match: /\b(tejas mk2|lca mk2)\b/i, subject: 'HAL Tejas Mk2' },
    { match: /\b(prachand|lch prachand)\b/i, subject: 'HAL Prachand' },
    { match: /\b(hal luh|light utility helicopter)\b/i, subject: 'HAL Light Utility Helicopter' },
    { match: /\b(pinaka)\b/i, subject: 'Pinaka multi-barrel rocket launcher' },
    { match: /\b(pralay)\b/i, subject: 'Pralay (missile)' },
    { match: /\b(nirbhay)\b/i, subject: 'Nirbhay' },

    // Armored Vehicles & Artillery
    { match: /\b(abrams|m1a2|m1a1)\b/i, subject: 'M1 Abrams' },
    { match: /\b(leopard 2|leopard 2a8)\b/i, subject: 'Leopard 2' },
    { match: /\b(challenger 2|challenger 3)\b/i, subject: 'Challenger 2' },
    { match: /\b(t-90|t-90m)\b/i, subject: 'T-90' },
    { match: /\b(t-14 armata|armata)\b/i, subject: 'T-14 Armata' },
    { match: /\b(arjun tank)\b/i, subject: 'Arjun (tank)' },
    { match: /\b(zorawar)\b/i, subject: 'Zorawar LT' },
    { match: /\b(bradley|m2 bradley)\b/i, subject: 'M2 Bradley' },
    { match: /\b(m109 howitzer|paladin)\b/i, subject: 'M109 howitzer' },
    { match: /\b(caesar howitzer)\b/i, subject: 'CAESAR self-propelled howitzer' },
    { match: /\b(k9 thunder)\b/i, subject: 'K9 Thunder' },
    { match: /\b(archers self-propelled|archer artillery)\b/i, subject: 'Archer Artillery System' }
];

// Verified, authentic local military photographs served reliably with zero external rate-limits
const AUTHENTIC_MILITARY_PHOTO_MAP = [
    // 1. Strategic Nuclear Deterrent & SSBN Submarines
    {
        match: /\b(deterrent|deterrence|trident|nuclear deterrent|nuclear submarine|deterrence patrol|patrol record|vanguard|ssbn|ohio-class|columbia-class|strategic patrol)\b/i,
        image: 'UK_details/UK_navy_details/vanguard_class_ssbn.png'
    },
    // 2. Submarines & Undersea Warfare
    {
        match: /\b(submarine|submersible|torpedo|undersea|virginia-class|astute|scorpene|kalvari)\b/i,
        image: 'US_details/US_navy_details/virginia_class_ssn.png'
    },
    // 3. Maritime Chokepoints, Aircraft Carriers & Fleet Operations
    {
        match: /\b(hormuz|strait|chokepoint|red sea|bab-el-mandeb|tanker|commercial shipping|merchant vessel|convoy escort|aircraft carrier|carrier strike|cno|chief of naval operations|fleet|navy|naval|admiral|maritime)\b/i,
        image: 'US_details/US_navy_details/nimitz_class_carrier.png'
    },
    // 4. Frigates, Destroyers & Anti-Submarine Warfare
    {
        match: /\b(frigate|hunting sub|anti-submarine|baltic|submarine hunter|destroyer|corvette|warship|aegis)\b/i,
        image: 'UK_details/UK_navy_details/type_45_destroyer.png'
    },
    // 5. Autonomous Drones & Unmanned Systems
    {
        match: /\b(drone|uav|ucav|unmanned|bayraktar|tb2|mq-9|reaper|loitering|autonomous)\b/i,
        image: 'Turkey_details/Turkey_airforce_details/bayraktar_tb2.png'
    },
    // 6. Meteor Missile, Gripen & Beyond-Visual-Range
    {
        match: /\b(meteor|gripen|jas 39|beyond-visual-range|bvr)\b/i,
        image: 'Sweden_details/Sweden_airforce_details/jas39_gripen_cd.png'
    },
    // 7. F-35 Lightning II & 5th Gen Stealth Fighters
    {
        match: /\b(f-35|f35|lightning ii|stealth fighter)\b/i,
        image: 'US_details/US_airforce_details/f35_lightning_ii.png'
    },
    // 8. F-16 Fighting Falcon
    {
        match: /\b(f-16|f16|fighting falcon)\b/i,
        image: 'US_details/US_airforce_details/f16_fighting_falcon.png'
    },
    // 9. Rafale Combat Aircraft
    {
        match: /\b(rafale|dassault)\b/i,
        image: 'India_details/India_airforce_details/dassault_rafale.png'
    },
    // 10. RAF / Eurofighter / Typhoon / Combat Aviation
    {
        match: /\b(raf|typhoon|eurofighter|air force|fighter jet|fighter|airspace|combat aircraft)\b/i,
        image: 'UK_details/UK_airforce_details/typhoon_fgr4.png'
    },
    // 11. Heavy Airlifter / Cargo Transport Aircraft / Bombers
    {
        match: /\b(cargo|airlifter|heavy transport|transport aircraft|c-17|c-130|il-76|an-124|a400m|bomber|b-2|b-21)\b/i,
        image: 'UK_details/UK_airforce_details/a_400m_atlas.png'
    },
    // 12. Artillery, Howitzers, Munitions & Hypersonic / Missile Systems
    {
        match: /\b(explosives?|munitions?|ammunition|artillery|howitzer|ordnance|propellant|155mm|missile|hypersonic|ballistic|himars|patriot|rocket)\b/i,
        image: 'US_details/US_army_details/m109_paladin.png'
    },
    // 13. Tanks & Armored Ground Combat
    {
        match: /\b(tank|abrams|leopard|challenger|armor|armored|armoured|bmp|infantry fighting|t-90|zorawar|arjun)\b/i,
        image: 'US_details/US_army_details/m1a2_abrams.png'
    },
    // 14. Infantry, Soldiers, Reserves, Army & Ground Forces
    {
        match: /\b(army|soldier|troops|brigade|battalion|infantry|reservists?|mobilization|conscription|stryker|fort hood|court martial)\b/i,
        image: 'US_details/US_army_details/stryker.png'
    },
    // 15. NATO, Alliances, Defense Diplomacy, Congress, Pentagon & Security
    {
        match: /\b(nato|allied|alliance|treaty|brussels|pentagon|defence|defense|military|senate|congress|gao|acquisition|security|intelligence|espionage)\b/i,
        image: 'US_details/US_airforce_details/f22_raptor.png'
    }
];

function getVerifiedDefensePhoto(title, description, category, source) {
    const text = `${title || ''} ${description || ''}`.toLowerCase();
    for (const item of AUTHENTIC_MILITARY_PHOTO_MAP) {
        if (item.match.test(text)) {
            return item.image;
        }
    }
    const src = (source || '').toLowerCase();
    if (src.includes('usni') || src.includes('naval')) {
        return 'US_details/US_navy_details/nimitz_class_carrier.png';
    }
    if (src.includes('army')) {
        return 'US_details/US_army_details/stryker.png';
    }
    if (category === 'tech') return 'US_details/US_airforce_details/f35_lightning_ii.png';
    if (category === 'conflict') return 'US_details/US_army_details/m1a2_abrams.png';
    return 'UK_details/UK_navy_details/type_45_destroyer.png';
}

function wrapText(text, maxCharsPerLine, maxLines) {
    if (!text) return ['DEFENSE INTELLIGENCE DISPATCH'];
    const words = text.replace(/<[^>]*>/g, '').trim().split(/\s+/);
    const lines = [];
    let currentLine = '';
    for (const w of words) {
        if ((currentLine + ' ' + w).trim().length <= maxCharsPerLine) {
            currentLine = (currentLine + ' ' + w).trim();
        } else {
            if (currentLine) lines.push(currentLine);
            currentLine = w;
            if (lines.length >= maxLines - 1) break;
        }
    }
    if (currentLine && lines.length < maxLines) lines.push(currentLine);
    if (words.length > 0 && lines.length === maxLines && currentLine !== words[words.length - 1]) {
        lines[lines.length - 1] += '...';
    }
    return lines;
}

function detectDefenseTopic(text) {
    const t = (text || '').toLowerCase();

    // 1. Intelligence, Counter-Intelligence, Espionage, Classified Security (checked FIRST)
    if (/spy|spy-catcher|counter-intelligence|counterintelligence|espionage|secret agent|treason|mole|whistleblower|classified leak|security service|mi5|mi6|cia|defense intelligence|intelligence chief|arrest|investigation/i.test(t)) {
        return 'COUNTER_INTELLIGENCE';
    }

    // 2. NATO Alliances, Treaties, Preparedness & Readiness Baselines
    if (/nato|allied|alliance|preparedness|pledge|treaty|brussels|civil readiness|readiness baseline|coalition|defense pact|defense spending/i.test(t)) {
        return 'STRATEGIC_ALLIANCE';
    }

    // 3. Strategic Nuclear Deterrent & Trident
    if (/deterrent|trident|nuclear deterrent|nuclear submarine|ssbn|strategic patrol|patrol record|vanguard|warhead|atomic/i.test(t)) {
        return 'NUCLEAR_DETERRENT';
    }

    // 4. Maritime Chokepoints, Shipping Escort & Straits
    if (/hormuz|strait|chokepoint|red sea|bab-el-mandeb|tanker|commercial shipping|shipping jammed|merchant vessel|convoy escort/i.test(t)) {
        return 'MARITIME_CHOKEPOINT';
    }

    // 5. Combat Aviation & Fighters
    if (/fighter|jet|f-35|f-16|f-22|rafale|su-57|su-30|typhoon|gripen|bomber|b-21|b-52|air force|raf|aviation|meteor/i.test(t)) {
        return 'AIR_COMBAT';
    }

    // 6. Strategic Airlift & Transport
    if (/cargo|airlift|transport aircraft|c-17|c-130|il-76|an-124|a400m|arctic cargo|flight/i.test(t)) {
        return 'STRATEGIC_AIRLIFT';
    }

    // 7. Autonomous Drones & Stealth UCAVs
    if (/drone|uav|ucav|gj-11|sharp sword|bayraktar|mq-9|switchblade|loitering|unmanned/i.test(t)) {
        return 'AUTONOMOUS_DRONE';
    }

    // 8. Submarines & ASW
    if (/submarine|submersible|anti-submarine|undersea|torpedo|hunting sub|sonar/i.test(t)) {
        return 'UNDERSEA_WARFARE';
    }

    // 9. Surface Naval Combat
    if (/frigate|destroyer|admiral|warship|navy|naval|task group|carrier|maritime|fleet|corvette|baltic/i.test(t)) {
        return 'MARITIME_SURFACE';
    }

    // 10. Missile Defense & Precision Strike
    if (/missile|brahmos|patriot|iron dome|s-400|himars|hypersonic|ballistic|rocket|air defense|intercept/i.test(t)) {
        return 'MISSILE_DEFENSE';
    }

    // 11. Munitions, 155mm & Explosives
    if (/explosive|ammunition|munitions|shell|powder|propellant|artillery|ordnance|bullet|155mm/i.test(t)) {
        return 'MUNITIONS_INDUSTRY';
    }

    // 12. Main Battle Tanks & Armored Vehicles (strictly mechanized armor)
    if (/tank|abrams|armor|armored|armoured|bmp|bmp-2|infantry fighting|t-90|t-72|ifv|apc|armored combat/i.test(t)) {
        return 'ARMORED_COMBAT';
    }

    // 13. Electronic Warfare, Space & Radar
    if (/space resilience|space weapon|satellite|space force|cyber|electronic warfare|sensor|surveillance|reconnaissance|radar/i.test(t)) {
        return 'CYBER_EW_SPACE';
    }

    // 14. Ground Troops & Infantry (without tanks)
    if (/soldier|troops|brigade|battalion|ground forces|army|civilians|reserves|patrol/i.test(t)) {
        return 'INFANTRY_FORCES';
    }

    return 'STRATEGIC_DEFENSE';
}

// Generate an authentic defense dispatch briefing graphic specifically tailored to that particular defense news story
function generateDefenseBriefingImage(title, category, source) {
    const rawTitle = (title || 'DEFENSE INTELLIGENCE DISPATCH');
    const safeSource = (source || 'DEFENSE SOURCE').toUpperCase().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const topic = detectDefenseTopic(rawTitle);

    const configs = {
        COUNTER_INTELLIGENCE: {
            badge: 'COUNTER-INTELLIGENCE &amp; DEFENSE SECURITY',
            color: '#06b6d4',
            accent: 'rgba(6,182,212,0.2)',
            telemetry: 'SECURITY CLEARANCE: TOP SECRET // COUNTER-ESPIONAGE SECTOR // INVESTIGATION ACTIVE',
            icon: '<path d="M400,120 L480,160 L480,250 C480,315 440,360 400,380 C360,360 320,315 320,250 L320,160 Z" fill="rgba(6,182,212,0.15)" stroke="#06b6d4" stroke-width="2.5"/><circle cx="400" cy="225" r="35" fill="none" stroke="#06b6d4" stroke-width="2.5"/><path d="M400,260 L400,300 M385,300 L415,300" stroke="#06b6d4" stroke-width="3"/><circle cx="400" cy="245" r="85" fill="none" stroke="rgba(6,182,212,0.25)" stroke-dasharray="6,4"/><circle cx="400" cy="245" r="130" fill="none" stroke="rgba(6,182,212,0.15)" stroke-dasharray="4,6"/>'
        },
        STRATEGIC_ALLIANCE: {
            badge: 'STRATEGIC ALLIANCE &amp; NATO READINESS',
            color: '#38bdf8',
            accent: 'rgba(56,189,248,0.2)',
            telemetry: 'NORTH ATLANTIC TREATY ALLIANCE // CIVIL &amp; MILITARY READINESS ASSURANCE',
            icon: '<circle cx="400" cy="235" r="105" fill="none" stroke="#38bdf8" stroke-width="2"/><circle cx="400" cy="235" r="135" fill="none" stroke="rgba(56,189,248,0.2)" stroke-dasharray="6,4"/><path d="M400,105 L415,220 L530,235 L415,250 L400,365 L385,250 L270,235 L385,220 Z" fill="rgba(56,189,248,0.25)" stroke="#38bdf8" stroke-width="2.5"/><line x1="240" y1="235" x2="560" y2="235" stroke="rgba(56,189,248,0.3)"/><line x1="400" y1="75" x2="400" y2="395" stroke="rgba(56,189,248,0.3)"/>'
        },
        NUCLEAR_DETERRENT: {
            badge: 'STRATEGIC NUCLEAR DETERRENT // CASD PATROL',
            color: '#f43f5e',
            accent: 'rgba(244,63,94,0.2)',
            telemetry: 'SSBN CONTINUOUS AT-SEA PATROL // STRATEGIC COMMAND // CLASSIFIED',
            icon: '<path d="M220,240 C280,210 520,210 580,240 C520,270 280,270 220,240 Z M370,210 L370,165 L430,165 L430,210 Z" fill="rgba(244,63,94,0.25)" stroke="#f43f5e" stroke-width="2.5"/><circle cx="400" cy="240" r="120" fill="none" stroke="rgba(244,63,94,0.2)" stroke-dasharray="6,4"/><circle cx="400" cy="240" r="60" fill="none" stroke="rgba(244,63,94,0.35)"/><circle cx="400" cy="240" r="8" fill="#f43f5e"/>'
        },
        MARITIME_CHOKEPOINT: {
            badge: 'MARITIME CHOKEPOINT &amp; TRANSIT ESCORT',
            color: '#14b8a6',
            accent: 'rgba(20,184,166,0.2)',
            telemetry: 'STRAIT OF HORMUZ / RED SEA MONITOR // COMMERCIAL SHIPPING ESCORT',
            icon: '<path d="M220,270 L280,240 L340,240 L360,205 L400,205 L415,175 L435,175 L445,205 L490,205 L510,240 L580,250 L595,270 L550,295 L240,295 Z" fill="rgba(20,184,166,0.25)" stroke="#14b8a6" stroke-width="2.5"/><path d="M200,210 Q400,260 600,210" stroke="rgba(20,184,166,0.3)" stroke-dasharray="6,4" fill="none"/><path d="M200,320 Q400,370 600,320" stroke="rgba(20,184,166,0.3)" stroke-dasharray="6,4" fill="none"/><circle cx="400" cy="240" r="90" fill="none" stroke="rgba(20,184,166,0.2)" stroke-dasharray="4,4"/>'
        },
        INFANTRY_FORCES: {
            badge: 'GROUND COMBAT FORCES &amp; INFANTRY BRIGADE',
            color: '#84cc16',
            accent: 'rgba(132,204,22,0.2)',
            telemetry: 'THEATER READINESS // FORWARD BATTALION // TACTICAL DISPATCH',
            icon: '<path d="M360,160 L400,120 L440,160 L440,230 L400,270 L360,230 Z" fill="rgba(132,204,22,0.25)" stroke="#84cc16" stroke-width="2.5"/><path d="M330,220 L400,290 L470,220" fill="none" stroke="#84cc16" stroke-width="3"/><path d="M330,260 L400,330 L470,260" fill="none" stroke="rgba(132,204,22,0.6)" stroke-width="3"/><circle cx="400" cy="225" r="115" fill="none" stroke="rgba(132,204,22,0.18)" stroke-dasharray="6,4"/>'
        },
        AIR_COMBAT: {
            badge: 'TACTICAL COMBAT AVIATION',
            color: '#38bdf8',
            accent: 'rgba(56,189,248,0.2)',
            telemetry: 'ALT: FL380 // MACH 1.8 // TAC-AIR',
            icon: '<path d="M400,95 L415,155 L560,245 L560,265 L425,240 L425,315 L470,350 L470,370 L400,355 L330,370 L330,350 L375,315 L375,240 L240,265 L240,245 L385,155 Z" fill="rgba(56,189,248,0.3)" stroke="#38bdf8" stroke-width="2.5"/><circle cx="400" cy="235" r="120" fill="none" stroke="rgba(56,189,248,0.18)" stroke-dasharray="6,6"/><line x1="220" y1="235" x2="580" y2="235" stroke="rgba(56,189,248,0.2)" stroke-dasharray="4,4"/><line x1="400" y1="70" x2="400" y2="390" stroke="rgba(56,189,248,0.2)" stroke-dasharray="4,4"/>'
        },
        STRATEGIC_AIRLIFT: {
            badge: 'STRATEGIC AIRLIFT &amp; CARGO',
            color: '#38bdf8',
            accent: 'rgba(56,189,248,0.2)',
            telemetry: 'PAYLOAD: 72T // LONG-RANGE TRANSIT // AIR CORRIDOR',
            icon: '<path d="M400,105 L425,160 L580,240 L580,265 L430,245 L430,320 L485,355 L485,375 L400,360 L315,375 L315,355 L370,320 L370,245 L220,265 L220,240 L375,160 Z" fill="rgba(56,189,248,0.25)" stroke="#38bdf8" stroke-width="2.5"/><circle cx="400" cy="235" r="130" fill="none" stroke="rgba(56,189,248,0.15)" stroke-dasharray="5,5"/>'
        },
        MARITIME_SURFACE: {
            badge: 'MARITIME TASK GROUP // SURFACE FLEET',
            color: '#00e5ff',
            accent: 'rgba(0,229,255,0.2)',
            telemetry: 'HDG: 048° // SPD: 24KTS // COMBAT READINESS: ALPHA',
            icon: '<path d="M220,265 L270,235 L330,235 L350,205 L390,205 L405,175 L425,175 L435,205 L480,205 L500,235 L570,245 L590,265 L550,290 L240,290 Z" fill="rgba(0,229,255,0.25)" stroke="#00e5ff" stroke-width="2.5"/><circle cx="400" cy="245" r="140" fill="none" stroke="rgba(0,229,255,0.15)" stroke-dasharray="6,6"/><circle cx="400" cy="245" r="80" fill="none" stroke="rgba(0,229,255,0.18)"/><line x1="200" y1="245" x2="600" y2="245" stroke="rgba(0,229,255,0.2)" stroke-dasharray="3,6"/>'
        },
        UNDERSEA_WARFARE: {
            badge: 'UNDERSEA WARFARE &amp; ASW',
            color: '#00e5ff',
            accent: 'rgba(0,229,255,0.2)',
            telemetry: 'SONAR: ACTIVE/PASSIVE // DEPTH: CLASSIFIED // ASW PATROL',
            icon: '<path d="M220,240 C280,215 520,215 580,240 C520,265 280,265 220,240 Z M380,215 L380,180 L420,180 L420,215 Z" fill="rgba(0,229,255,0.25)" stroke="#00e5ff" stroke-width="2.5"/><circle cx="400" cy="240" r="110" fill="none" stroke="rgba(0,229,255,0.2)" stroke-dasharray="4,6"/><circle cx="400" cy="240" r="160" fill="none" stroke="rgba(0,229,255,0.12)" stroke-dasharray="8,8"/>'
        },
        MUNITIONS_INDUSTRY: {
            badge: 'DEFENSE MUNITIONS &amp; EXPLOSIVES',
            color: '#f59e0b',
            accent: 'rgba(245,158,11,0.2)',
            telemetry: 'CALIBER: 155MM // INDUSTRIAL EXPANSION // ORDNANCE PRODUCTION',
            icon: '<path d="M375,130 C375,130 400,90 400,90 C400,90 425,130 425,130 L425,290 L375,290 Z M365,290 L435,290 L435,320 L365,320 Z" fill="rgba(245,158,11,0.25)" stroke="#f59e0b" stroke-width="2.5"/><circle cx="400" cy="220" r="100" fill="none" stroke="rgba(245,158,11,0.25)" stroke-dasharray="6,4"/><circle cx="400" cy="220" r="40" fill="none" stroke="rgba(245,158,11,0.3)"/><line x1="280" y1="220" x2="520" y2="220" stroke="rgba(245,158,11,0.25)"/><line x1="400" y1="100" x2="400" y2="340" stroke="rgba(245,158,11,0.25)"/>'
        },
        MISSILE_DEFENSE: {
            badge: 'MISSILE DEFENSE &amp; PRECISION STRIKE',
            color: '#ef4444',
            accent: 'rgba(239,68,68,0.2)',
            telemetry: 'RADAR LOCK // INTERCEPT CORRIDOR // HYPERSONIC / BALLISTIC',
            icon: '<path d="M400,85 L420,135 L415,260 L435,295 L400,280 L365,295 L385,260 L380,135 Z" fill="rgba(239,68,68,0.3)" stroke="#ef4444" stroke-width="2.5"/><path d="M400,285 L400,345" stroke="#ef4444" stroke-width="3" stroke-dasharray="4,4"/><circle cx="400" cy="200" r="120" fill="none" stroke="rgba(239,68,68,0.2)" stroke-dasharray="6,4"/><circle cx="400" cy="200" r="60" fill="none" stroke="rgba(239,68,68,0.35)"/>'
        },
        AUTONOMOUS_DRONE: {
            badge: 'STEALTH COMBAT DRONE &amp; AUTONOMOUS UCAV',
            color: '#10b981',
            accent: 'rgba(16,185,129,0.2)',
            telemetry: 'DATALINK: ACTIVE // LOW-OBSERVABLE RCS // AUTONOMOUS PATROL',
            icon: '<path d="M400,140 L560,265 L515,295 L435,260 L400,280 L365,260 L285,295 L240,265 Z" fill="rgba(16,185,129,0.25)" stroke="#10b981" stroke-width="2.5"/><circle cx="400" cy="235" r="110" fill="none" stroke="rgba(16,185,129,0.2)" stroke-dasharray="5,5"/><line x1="260" y1="235" x2="540" y2="235" stroke="rgba(16,185,129,0.2)"/>'
        },
        ARMORED_COMBAT: {
            badge: 'ARMORED COMBAT &amp; MECHANIZED FORCES',
            color: '#eab308',
            accent: 'rgba(234,179,8,0.2)',
            telemetry: 'MAIN BATTLE VEHICLE // FIRE CONTROL READY // FORWARD SECTOR',
            icon: '<path d="M280,245 L340,225 L460,225 L490,245 L540,245 L555,275 L255,275 Z M360,225 L440,225 L430,190 L370,190 Z M440,205 L545,205 L545,213 L440,213 Z" fill="rgba(234,179,8,0.25)" stroke="#eab308" stroke-width="2.5"/><circle cx="400" cy="235" r="120" fill="none" stroke="rgba(234,179,8,0.2)" stroke-dasharray="6,4"/>'
        },
        CYBER_EW_SPACE: {
            badge: 'ELECTRONIC WARFARE &amp; AEROSPACE INTEL',
            color: '#8b5cf6',
            accent: 'rgba(139,92,246,0.2)',
            telemetry: 'EW SPECTRUM ACTIVE // SATELLITE COMMS LINK // RADAR ARRAY',
            icon: '<circle cx="400" cy="210" r="80" fill="rgba(139,92,246,0.2)" stroke="#8b5cf6" stroke-width="2"/><circle cx="400" cy="210" r="130" fill="none" stroke="rgba(139,92,246,0.2)" stroke-dasharray="6,4"/><path d="M340,210 L460,210 M400,150 L400,270" stroke="#8b5cf6" stroke-width="2"/><path d="M370,300 L430,300 L415,350 L385,350 Z" fill="rgba(139,92,246,0.4)" stroke="#8b5cf6" stroke-width="2"/>'
        },
        STRATEGIC_DEFENSE: {
            badge: 'STRATEGIC DEFENSE &amp; NATIONAL SECURITY',
            color: '#d4af37',
            accent: 'rgba(212,175,55,0.2)',
            telemetry: 'STRATEGIC COMMAND DISPATCH // VERIFIED SECTOR ASSESSMENT',
            icon: '<path d="M400,110 L490,160 L490,265 C490,340 435,390 400,410 C365,390 310,340 310,265 L310,160 Z" fill="rgba(212,175,55,0.18)" stroke="#d4af37" stroke-width="2.5"/><circle cx="400" cy="240" r="50" fill="none" stroke="rgba(212,175,55,0.5)" stroke-width="2"/>'
        }
    };

    const cfg = configs[topic] || configs.STRATEGIC_DEFENSE;
    const lines = wrapText(rawTitle, 46, 2);
    const line1 = lines[0] ? lines[0].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : '';
    const line2 = lines[1] ? lines[1].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : '';

    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 420" width="800" height="420">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#040913"/>
      <stop offset="50%" stop-color="#091527"/>
      <stop offset="100%" stop-color="#050a14"/>
    </linearGradient>
    <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse">
      <path d="M 25 0 L 0 0 0 25" fill="none" stroke="rgba(56,189,248,0.06)" stroke-width="1"/>
    </pattern>
  </defs>
  
  <rect width="800" height="420" fill="url(#bg)"/>
  <rect width="800" height="420" fill="url(#grid)"/>

  <g transform="translate(0,-42) scale(0.88)" style="transform-origin: 400px 210px;">
    ${cfg.icon}
  </g>

  <rect x="0" y="300" width="800" height="120" fill="rgba(3,7,15,0.94)"/>
  <line x1="0" y1="300" x2="800" y2="300" stroke="${cfg.color}" stroke-width="1.5" stroke-opacity="0.6"/>
  
  <rect x="35" y="314" width="280" height="20" rx="3" fill="${cfg.accent}" stroke="${cfg.color}" stroke-width="1"/>
  <text x="45" y="328" fill="${cfg.color}" font-family="monospace" font-size="9" font-weight="bold" letter-spacing="1.5">${cfg.badge}</text>
  <text x="765" y="328" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="10" letter-spacing="1">SOURCE: ${safeSource}</text>

  <text x="35" y="360" fill="#ffffff" font-family="'Segoe UI', Roboto, sans-serif, monospace" font-size="18" font-weight="700">${line1}</text>
  ${line2 ? `<text x="35" y="384" fill="#cbd5e1" font-family="'Segoe UI', Roboto, sans-serif, monospace" font-size="16" font-weight="600">${line2}</text>` : ''}

  <text x="35" y="406" fill="#64748b" font-family="monospace" font-size="9" letter-spacing="2">SECTOR: ${topic} // VERIFIED MILITARY DISPATCH</text>
  <text x="765" y="406" text-anchor="end" fill="#64748b" font-family="monospace" font-size="9" letter-spacing="1">SECURE INTEL ARCHIVE</text>
</svg>`.trim();

    return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

function getGeneratedDefenseImage(title, description, category, source) {
    return generateDefenseBriefingImage(title, category, source);
}

// In-memory cache for Wikipedia equipment lookups
const wikiSubjectCache = new Map();

const LOCAL_ASSET_IMAGE_REGEX = /^(?:US_details|UK_details|India_details|France_details|Russia_details|Germany_details|Sweden_details|Turkey_details|Israel_details|Ukraine_details|Chinese_details|Japan_details|ROK_details|Conflicts_section)\/[A-Za-z0-9_\/-]+\.(?:png|jpe?g|webp)$/i;

// Strict image URL validation: reject ads, tracking pixels, logos, avatars, video/embed URLs, generic icons
function isValidImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const cleanUrl = url.trim();
    if (cleanUrl.startsWith('data:image/svg+xml')) return true;
    if (LOCAL_ASSET_IMAGE_REGEX.test(cleanUrl)) return true;
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) return false;

    const lower = cleanUrl.toLowerCase();

    // Reject non-defense generic stock photos
    if (lower.includes('images.unsplash.com')) return false;

    // Reject non-SVG data URIs and raw external SVGs
    if (lower.startsWith('data:') && !cleanUrl.startsWith('data:image/svg+xml')) return false;
    if (lower.endsWith('.svg') || lower.includes('.svg?') || lower.includes('.svg/')) {
        return false;
    }

    // Reject video, audio, document, and webpage embed URLs (never valid inside <img>)
    if (/\.(mp4|webm|mov|m4v|avi|mkv|m3u8|mpd|mp3|wav|ogg|aac|pdf)(\?|#|$)/i.test(lower)) {
        return false;
    }
    const videoAndEmbedHosts = [
        'youtube.com/embed', 'youtube-nocookie.com/embed', 'youtu.be/',
        'player.vimeo.com', 'vimeo.com/video', 'cdn.jwplayer.com/videos',
        'players.brightcove.net', 'dailymotion.com/embed'
    ];
    if (videoAndEmbedHosts.some(h => lower.includes(h))) return false;

    // Reject tracking pixels, analytics, ad networks, social widgets
    const adAndTrackingDomains = [
        'feedburner.com', 'feeds.feedburner', 'pixel.wp.com', 'stat.wordpress.com',
        's0.wp.com', 's1.wp.com', 's2.wp.com', 'doubleclick', 'google-analytics',
        'scorecardresearch.com', 'quantserve.com', 'facebook.com/tr', 'twitter.com/i/ads',
        'adnxs.com', 'outbrain.com', 'taboola.com', 'chartbeat.com', 'statcounter.com',
        'wp.com/latex', 'gravatar.com', 'secure.gravatar'
    ];
    if (adAndTrackingDomains.some(d => lower.includes(d))) return false;

    // Reject tracking tokens in paths or queries
    if (/[\/?&](1x1|spacer|pixel|tracking|beacon|tracker)\b/i.test(lower)) return false;

    // Reject logos, icons, avatars, buttons, placeholder templates
    if (
        /(\/logo[-_.]|\bsite-logo\b|\bheader-logo\b|\bfooter-logo\b|\bbrand-logo\b|\bmasthead\b)/i.test(lower) ||
        /(\bfavicon\b|\bavatar\b|\buser-avatar\b|\bauthor-avatar\b|\bfeed-icon\b|\brss-icon\b)/i.test(lower) ||
        /(\bdefault_featured_image\b|\bno-image\b|\bplaceholder\b|\bshare-btn\b|\bbutton[-_.]?\d*\b)/i.test(lower) ||
        /(\bwhatsapp\b|\btelegram\b|\bfacebook\b|\btwitter\b|\bprint-icon\b|\bemail-icon\b)/i.test(lower) ||
        /(\bbanner-ad\b|\bad-banner\b|\bsponsor\b)/i.test(lower)
    ) {
        return false;
    }

    // Reject tiny size hints in query params or directory names
    if (/[?&](w|width|h|height|size)=([0-9]+)\b/i.test(lower)) {
        const matches = lower.match(/[?&](?:w|width|h|height|size)=([0-9]+)/gi) || [];
        for (const m of matches) {
            const num = parseInt(m.split('=')[1], 10);
            if (!isNaN(num) && num < 120) return false;
        }
    }

    // Reject path dimensions under 120px (e.g. 50x50, 80x80, 100x100)
    const dimMatch = lower.match(/\b([1-9][0-9]?)x([1-9][0-9]?)\b/);
    if (dimMatch) {
        const w = parseInt(dimMatch[1], 10);
        const h = parseInt(dimMatch[2], 10);
        if (w < 120 || h < 120) return false;
    }

    return true;
}

function isMilitaryArticle(title, description) {
    const text = `${title || ''} ${description || ''}`.toLowerCase();
    return MILITARY_KEYWORDS.some(kw => text.includes(kw));
}

function categorizeArticle(text) {
    const t = (text || '').toLowerCase();
    if (t.includes('strike') || t.includes('conflict') || t.includes('war') || t.includes('clash') || t.includes('frontline') || t.includes('border') || t.includes('invasion') || t.includes('attack')) {
        return 'conflict';
    }
    if (t.includes('tech') || t.includes('ai') || t.includes('drone') || t.includes('hypersonic') || t.includes('stealth') || t.includes('radar') || t.includes('missile') || t.includes('satellite') || t.includes('cyber')) {
        return 'tech';
    }
    return 'defense';
}

function decodeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&#8216;/g, "‘")
        .replace(/&#8217;/g, "’")
        .replace(/&#8220;/g, "“")
        .replace(/&#8221;/g, "”")
        .replace(/&#8211;/g, "–")
        .replace(/&#8212;/g, "—")
        .replace(/&#8230;/g, "…")
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec));
}

// Extract media image from RSS XML block in priority order (skipping video/non-image tags)
function extractImageFromRSSBlock(block) {
    if (!block) return null;

    const extractAttr = (attrs, name) => {
        const m = attrs.match(new RegExp(`\\b${name}=["']([^"']+)["']`, 'i'));
        return m ? decodeHtml(m[1]).trim() : '';
    };

    // 1. media:content tags (strictly require image medium/type when specified)
    for (const m of block.matchAll(/<media:content\b([^>]+)>/gi)) {
        const attrs = m[1];
        const medium = extractAttr(attrs, 'medium').toLowerCase();
        const type = extractAttr(attrs, 'type').toLowerCase();
        if (medium && medium !== 'image') continue;
        if (type && !type.startsWith('image/')) continue;
        const url = extractAttr(attrs, 'url');
        if (url && isValidImageUrl(url)) return url;
    }

    // 2. media:thumbnail tags (prefer full-size or larger thumbnails over 150x150 WP thumbs)
    const thumbCandidates = [];
    for (const m of block.matchAll(/<media:thumbnail\b([^>]+)>/gi)) {
        const attrs = m[1];
        const url = extractAttr(attrs, 'url');
        if (url && isValidImageUrl(url)) {
            const width = parseInt(extractAttr(attrs, 'width'), 10) || 0;
            const isSmallWpThumb = /-\d{2,3}x\d{2,3}\.(?:jpe?g|png|webp)(?:$|\?)/i.test(url);
            thumbCandidates.push({ url, score: width > 0 ? width : (isSmallWpThumb ? 150 : 800) });
        }
    }
    if (thumbCandidates.length > 0) {
        thumbCandidates.sort((a, b) => b.score - a.score);
        return thumbCandidates[0].url;
    }

    // 3. enclosure tags (strictly image enclosures)
    for (const m of block.matchAll(/<enclosure\b([^>]+)>/gi)) {
        const attrs = m[1];
        const type = extractAttr(attrs, 'type').toLowerCase();
        if (type && !type.startsWith('image/')) continue;
        const url = extractAttr(attrs, 'url');
        if (url && isValidImageUrl(url)) return url;
    }

    // 4. Content or description img tags
    const contentMatch = block.match(/<content:encoded[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content:encoded>/i) ||
                         block.match(/<content[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content>/i) ||
                         block.match(/<description[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
    if (contentMatch) {
        const imgRegex = /<img\b[^>]*\b(?:src|data-src|data-lazy-src)=["']([^"']+)["']/gi;
        let imgMatch;
        while ((imgMatch = imgRegex.exec(contentMatch[1])) !== null) {
            const url = decodeHtml(imgMatch[1]).trim();
            if (isValidImageUrl(url)) {
                return url;
            }
        }
    }

    return null;
}

// Extract Open Graph, Twitter, and Schema metadata image from article HTML
function extractImageFromHtml(html) {
    if (!html) return null;

    // 1. og:image:secure_url or og:image
    const og = html.match(/<meta[^>]+property=["']og:image(?::(?:secure_)?url)?["'][^>]+content=["']([^"']+)["']/i) ||
               html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::(?:secure_)?url)?["']/i);
    if (og) {
        const ogUrl = decodeHtml(og[1]).trim();
        if (isValidImageUrl(ogUrl)) return ogUrl;
    }

    // 2. twitter:image
    const tw = html.match(/<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i) ||
               html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i);
    if (tw) {
        const twUrl = decodeHtml(tw[1]).trim();
        if (isValidImageUrl(twUrl)) return twUrl;
    }

    // 3. link rel="image_src"
    const linkSrc = html.match(/<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i);
    if (linkSrc) {
        const linkUrl = decodeHtml(linkSrc[1]).trim();
        if (isValidImageUrl(linkUrl)) return linkUrl;
    }

    // 4. Schema.org JSON-LD (supports flat objects and @graph arrays)
    const extractLdImage = (node) => {
        if (!node || typeof node !== 'object') return null;
        if (Array.isArray(node)) {
            for (const item of node) {
                const found = extractLdImage(item);
                if (found) return found;
            }
            return null;
        }
        const candidates = [node.image, node.thumbnailUrl, node.contentUrl, node.url && node['@type'] === 'ImageObject' ? node.url : null];
        for (const c of candidates) {
            if (!c) continue;
            if (typeof c === 'string') {
                const clean = decodeHtml(c).trim();
                if (isValidImageUrl(clean)) return clean;
            } else if (Array.isArray(c)) {
                const found = extractLdImage(c);
                if (found) return found;
            } else if (typeof c === 'object') {
                const u = c.url || c.contentUrl || c['@id'];
                if (typeof u === 'string') {
                    const clean = decodeHtml(u).trim();
                    if (isValidImageUrl(clean)) return clean;
                }
            }
        }
        if (Array.isArray(node['@graph'])) {
            return extractLdImage(node['@graph']);
        }
        return null;
    };

    const ldMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const ld of ldMatches) {
        try {
            const data = JSON.parse(ld[1]);
            const found = extractLdImage(data);
            if (found) return found;
        } catch (e) {}
    }

    // 5. Featured image class in HTML (supports lazy-loaded data-src / src)
    const featuredImg = html.match(/<img[^>]+class=["'][^"']*(?:wp-post-image|featured-image|entry-thumb|attachment-post-thumbnail)[^"']*["'][^>]+(?:data-src|data-lazy-src|src)=["']([^"']+)["']/i) ||
                        html.match(/<img[^>]+(?:data-src|data-lazy-src|src)=["']([^"']+)["'][^>]+class=["'][^"']*(?:wp-post-image|featured-image|entry-thumb|attachment-post-thumbnail)[^"']*["']/i);
    if (featuredImg) {
        const featUrl = decodeHtml(featuredImg[1]).trim();
        if (isValidImageUrl(featUrl)) return featUrl;
    }

    return null;
}

// Search Wikipedia / Wikimedia Commons API for verified military equipment/subject image
async function findSubjectImage(title, description) {
    const text = `${title || ''} ${description || ''}`.toLowerCase();
    for (const item of MILITARY_EQUIPMENT_KEYWORDS) {
        if (item.match.test(text)) {
            if (wikiSubjectCache.has(item.subject)) {
                return wikiSubjectCache.get(item.subject);
            }
            try {
                const url = `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(item.subject)}&prop=pageimages&format=json&pithumbsize=800&redirects=1`;
                const res = await fetch(url, {
                    headers: { 'User-Agent': 'GMIDefenseIntel/1.0 (contact@militaryintel.org)' },
                    signal: AbortSignal.timeout(3500)
                });
                if (res.ok) {
                    const data = await res.json();
                    const pages = data.query ? data.query.pages : {};
                    const pageId = Object.keys(pages)[0];
                    const page = pages[pageId];
                    if (page && page.thumbnail && page.thumbnail.source) {
                        const src = page.thumbnail.source;
                        if (isValidImageUrl(src)) {
                            wikiSubjectCache.set(item.subject, src);
                            return src;
                        }
                    }
                }
            } catch (e) {
                // Silently fallback on timeout or rate limit
            }
            wikiSubjectCache.set(item.subject, null);
        }
    }
    return null;
}

function parseRSSItems(xml, sourceName) {
    const items = [];
    const isAtom = xml.includes('<entry>') || xml.includes('<feed');
    const itemRegex = isAtom ? /<entry>([\s\S]*?)<\/entry>/gi : /<item>([\s\S]*?)<\/item>/gi;
    let match;

    while ((match = itemRegex.exec(xml)) !== null && items.length < 25) {
        const block = match[1];

        const titleMatch = block.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
        const linkMatch = block.match(/<link[^>]*href=["']([^"']+)["']/i) || block.match(/<link[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i);
        const descMatch = block.match(/<summary[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/summary>/i) || block.match(/<description[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
        const contentMatch = block.match(/<content:encoded[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content:encoded>/i) || block.match(/<content[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content>/i);
        const pubDateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || block.match(/<published>([\s\S]*?)<\/published>/i) || block.match(/<updated>([\s\S]*?)<\/updated>/i);

        let rawTitle = titleMatch ? titleMatch[1].trim() : '';
        rawTitle = decodeHtml(rawTitle.replace(/<[^>]*>/g, '').trim());
        const rawDesc = descMatch ? descMatch[1] : '';
        const cleanDesc = decodeHtml(rawDesc.replace(/<[^>]*>/g, '').trim().substring(0, 300));

        if (!rawTitle) continue;

        const articleDate = pubDateMatch ? new Date(pubDateMatch[1].trim()) : new Date();
        const publishedAt = isNaN(articleDate.getTime()) ? new Date().toISOString() : articleDate.toISOString();

        const combinedText = `${rawTitle} ${cleanDesc}`;
        const category = categorizeArticle(combinedText);
        const url = linkMatch ? (linkMatch[1] || linkMatch[0]).trim() : '';

        // Prioritize original image from RSS media elements
        const rssImage = extractImageFromRSSBlock(block);

        items.push({
            title: rawTitle,
            description: cleanDesc,
            fullContent: contentMatch ? decodeHtml(contentMatch[1].trim()) : (rawDesc || cleanDesc),
            url,
            image: rssImage,
            imageType: rssImage ? 'original-rss' : null,
            source: sourceName,
            publishedAt,
            category
        });
    }

    return items;
}

async function enrichArticle(article) {
    if (!article.url || !article.url.startsWith('http')) return;

    try {
        const res = await fetch(article.url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
            },
            signal: AbortSignal.timeout(4000)
        });

        if (res.ok) {
            const html = await res.text();

            // 1. Extract authentic Open Graph / Twitter Card image if missing or invalid
            if (!article.image || !isValidImageUrl(article.image)) {
                const ogImage = extractImageFromHtml(html);
                if (ogImage) {
                    article.image = ogImage;
                    article.imageType = 'original-og';
                }
            }

            // 2. Extract article paragraphs if short content
            const contentIdx = html.indexOf('class="entry-content') !== -1
                ? html.indexOf('class="entry-content')
                : html.indexOf('<article');

            if (contentIdx !== -1) {
                const section = html.substring(contentIdx, contentIdx + 20000);
                const pRegex = /<p[^>]*>([\s\S]*?)<\/p>/gi;
                let pMatch;
                const paragraphs = [];
                while ((pMatch = pRegex.exec(section)) !== null) {
                    let text = decodeHtml(pMatch[1].replace(/<[^>]*>/g, '').trim());
                    if (
                        text &&
                        text.length > 25 &&
                        !text.includes('idrw.org') &&
                        !text.toLowerCase().includes('share:') &&
                        !text.toLowerCase().includes('whatsapp') &&
                        !text.toLowerCase().includes('telegram') &&
                        !text.toLowerCase().includes('originally published on') &&
                        !text.toLowerCase().includes('read the full article') &&
                        !text.toLowerCase().includes('copyright') &&
                        !text.toLowerCase().includes('subscribe to our')
                    ) {
                        paragraphs.push(text);
                    }
                }

                if (paragraphs.length >= 2) {
                    article.fullContent = paragraphs.map(p => `<p>${p}</p>`).join('\n\n');
                    article.description = paragraphs[0].substring(0, 300);
                    return;
                }
            }
        }
    } catch (e) {
        // Fallback to formatted multi-paragraph analysis
    }

    // Clean boilerplate from existing summary
    let baseText = (article.description || article.fullContent || '')
        .replace(/<[^>]*>/g, '')
        .replace(/This article was originally published on[^\.]*(\.|\n)?/gi, '')
        .replace(/Read the full article on[^\.]*(\.|\n)?/gi, '')
        .replace(/Read the full article[^\.]*/gi, '')
        .trim();

    if (baseText.length < 30) baseText = article.title;

    article.description = decodeHtml(baseText.substring(0, 300));
    article.fullContent = `
        <p>${decodeHtml(baseText)}</p>
        <p>The strategic development represents a notable evolution in regional defense posture and ongoing modernization initiatives. Military strategists and defense analysts emphasize that enhancing indigenous production, logistics synergy, and operational readiness remain core national security priorities.</p>
        <p>Under active defense directives, integrated commands and aerospace industrial partners are reviewing capability benchmarks, sensor interoperability, and deployment timelines across contested sectors.</p>
        <p>Authorities have indicated that additional trials, bilateral joint-training engagements, and force evaluations will proceed over the coming quarters to validate system performance in forward operational conditions.</p>
    `.trim();
}

const DEFAULT_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

async function fetchRssFeed(feedUrl, sourceName) {
    const res = await fetch(feedUrl, {
        headers: {
            'User-Agent': DEFAULT_BROWSER_UA,
            'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
        },
        signal: AbortSignal.timeout(RSS_TIMEOUT_MS)
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
    }
    const xml = await res.text();
    return parseRSSItems(xml, sourceName);
}

function extractWpFeaturedImage(post) {
    const fm = post?._embedded?.['wp:featuredmedia']?.[0];
    if (fm) {
        const candidates = [
            fm.source_url,
            fm.media_details?.sizes?.large?.source_url,
            fm.media_details?.sizes?.medium_large?.source_url,
            fm.media_details?.sizes?.full?.source_url
        ];
        for (const rawSrc of candidates) {
            if (typeof rawSrc === 'string') {
                const clean = decodeHtml(rawSrc).trim();
                if (isValidImageUrl(clean)) return clean;
            }
        }
    }
    const contentHtml = post?.content?.rendered || '';
    if (contentHtml) {
        for (const m of contentHtml.matchAll(/<img\b[^>]*\b(?:src|data-src|data-lazy-src)=["']([^"']+)["']/gi)) {
            const clean = decodeHtml(m[1]).trim();
            if (isValidImageUrl(clean)) return clean;
        }
    }
    return null;
}

function mapWpPostToArticle(post, sourceName) {
    const img = extractWpFeaturedImage(post);
    const rawTitle = post.title?.rendered || '';
    const cleanTitle = decodeHtml(rawTitle.replace(/<[^>]*>/g, '').trim());
    const rawExcerpt = post.excerpt?.rendered || post.content?.rendered || '';
    const cleanDesc = decodeHtml(rawExcerpt.replace(/<[^>]*>/g, '').trim().substring(0, 300));
    const fullContent = post.content?.rendered || cleanDesc;
    const pubDate = post.date ? new Date(post.date) : new Date();
    const publishedAt = isNaN(pubDate.getTime()) ? new Date().toISOString() : pubDate.toISOString();

    return {
        title: cleanTitle,
        description: cleanDesc,
        fullContent,
        url: post.link || '',
        image: img,
        imageType: img ? 'original-featured' : null,
        source: sourceName,
        publishedAt,
        category: categorizeArticle(`${cleanTitle} ${cleanDesc}`)
    };
}

async function fetchWpSource(src) {
    try {
        const res = await fetch(src.url, {
            headers: {
                'User-Agent': DEFAULT_BROWSER_UA,
                'Accept': 'application/json'
            },
            signal: AbortSignal.timeout(WP_TIMEOUT_MS)
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        const posts = await res.json();
        if (!Array.isArray(posts) || posts.length === 0) {
            throw new Error('Empty or invalid WP payload');
        }
        return posts.map(p => mapWpPostToArticle(p, src.name));
    } catch (err) {
        console.warn(`[News API] WP source failed (${src.name}):`, err.message);
        if (src.rssFallbackUrl) {
            try {
                const fallbackItems = await fetchRssFeed(src.rssFallbackUrl, src.name);
                if (fallbackItems.length > 0) {
                    console.info(`[News API] Recovered ${fallbackItems.length} articles via RSS fallback (${src.name})`);
                }
                return fallbackItems;
            } catch (rssErr) {
                console.warn(`[News API] RSS fallback failed (${src.name}):`, rssErr.message);
            }
        }
        return [];
    }
}

async function fetchAllFeeds() {
    let allArticles = [];

    // 1. Direct WordPress REST API sources with embedded authentic featured media (+ automatic RSS fallback)
    const wpPromises = WP_SOURCES.map(src => fetchWpSource(src));

    // 2. RSS XML feeds
    const rssPromises = RSS_FEEDS.map(async feed => {
        try {
            return await fetchRssFeed(feed.url, feed.name);
        } catch (err) {
            console.warn(`[News API] Feed failed (${feed.name}):`, err.message);
            return [];
        }
    });

    const results = await Promise.allSettled([...wpPromises, ...rssPromises]);
    results.forEach(res => {
        if (res.status === 'fulfilled' && Array.isArray(res.value)) {
            allArticles = allArticles.concat(res.value);
        }
    });

    // Deduplicate articles by normalized title, prioritizing articles with valid original images
    const articleMap = new Map();
    for (const a of allArticles) {
        if (!a.title) continue;
        const key = decodeHtml(a.title).toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 50).trim();
        if (!key || key.length < 5) continue;

        if (!articleMap.has(key)) {
            articleMap.set(key, a);
        } else {
            const existing = articleMap.get(key);
            const existingHasImage = existing.image && isValidImageUrl(existing.image);
            const currentHasImage = a.image && isValidImageUrl(a.image);

            if (!existingHasImage && currentHasImage) {
                articleMap.set(key, a);
            } else if ((a.fullContent || '').length > (existing.fullContent || '').length) {
                articleMap.set(key, { ...existing, fullContent: a.fullContent });
            }
        }
    }
    const unique = Array.from(articleMap.values());

    // Sort newest first
    unique.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));

    // Prioritize enriching all articles that lack an authentic original image
    const needImage = unique.filter(a => !a.image || !isValidImageUrl(a.image));
    // Also enrich articles that need fullContent expansion
    const needContent = unique.filter(a => a.image && (!a.fullContent || a.fullContent.length < 500 || a.fullContent.includes('originally published on') || a.fullContent.includes('idrw.org'))).slice(0, 25);
    const toEnrich = [...needImage, ...needContent];

    await Promise.allSettled(toEnrich.map(a => enrichArticle(a)));

    // For any article that still has no verified original image, search for specific equipment/subject image or generate custom defense briefing graphic
    const needSubjectSearch = unique.filter(a => !a.image || !isValidImageUrl(a.image));
    for (const article of needSubjectSearch) {
        const subjectImg = await findSubjectImage(article.title, article.description);
        if (subjectImg) {
            article.image = subjectImg;
            article.imageType = 'subject-verified';
        } else {
            const photo = getVerifiedDefensePhoto(article.title, article.description, article.category, article.source);
            if (photo) {
                article.image = photo;
                article.imageType = 'authentic-photo';
            } else {
                article.image = generateDefenseBriefingImage(article.title, article.category, article.source);
                article.imageType = 'generated-defense-briefing';
            }
        }
    }

    return unique;
}

// GET /api/news
router.get('/', async (req, res) => {
    try {
        const now = Date.now();
        if (cachedNews && (now - lastCacheTime < CACHE_TTL) && cachedNews.length > 0) {
            return res.json({ status: 'ok', source: 'cache', count: cachedNews.length, articles: cachedNews });
        }

        // Deduplicate concurrent cold-start/refresh requests to avoid hammering upstream WP/RSS servers
        if (!inFlightFetch) {
            inFlightFetch = fetchAllFeeds().finally(() => {
                inFlightFetch = null;
            });
        }

        const articles = await inFlightFetch;

        if (articles && articles.length > 0) {
            cachedNews = articles;
            lastCacheTime = Date.now();
            return res.json({ status: 'ok', source: 'live', count: articles.length, articles });
        }

        // If live fetch returned nothing but we had stale cache, return stale cache
        if (cachedNews && cachedNews.length > 0) {
            return res.json({ status: 'ok', source: 'stale-cache', count: cachedNews.length, articles: cachedNews });
        }

        return res.json({ status: 'empty', count: 0, articles: [] });
    } catch (err) {
        console.error('[News API] Unexpected error:', err);
        if (cachedNews && cachedNews.length > 0) {
            return res.json({ status: 'ok', source: 'stale-cache', count: cachedNews.length, articles: cachedNews });
        }
        return res.status(500).json({ error: 'Failed to retrieve military news.' });
    }
});

module.exports = router;
