"""Build web/shared/data/places.json for Afterglow's place detector.

Sources (downloaded into the system temp directory, never into the repo):
  - GeoNames cities15000.zip and countryInfo.txt (CC BY 4.0)
  - A hand-picked landmark list defined in this file

Usage:  python tools/build_places.py [--out PATH] [--cache DIR] [--max-bytes N]

Entry format (all fields except name/display/kind optional):
  name     canonical name
  display  what to show ("Chicago, IL", "Golden Gate Bridge, San Francisco")
  kind     city | state | country | region | neighborhood | street | bridge | arena | landmark
  aliases  extra phrases that also match
  exact    subset of aliases (or the name) that must match with their original capitalization
  amb      1 = ambiguous common word: matches only when capitalized mid-line or after in/to/from/at
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
import tempfile
import unicodedata
import urllib.request
import zipfile
from pathlib import Path

GEONAMES = "https://download.geonames.org/export/dump/"
ATTRIBUTION = (
    "City and country data from GeoNames (https://www.geonames.org), "
    "licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). "
    "Landmarks are hand-curated."
)

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / "web" / "shared" / "data" / "places.json"

# Population thresholds (trimmed automatically if the output is too large).
US_CA_MIN_POP = 15000
ENGLISH_MIN_POP = 50000  # GB, AU, NZ, IE
OTHER_MIN_POP = 500000  # everywhere else (capitals: CAPITAL_MIN_POP)
CAPITAL_MIN_POP = 100000
ENGLISH_COUNTRIES = {"GB", "AU", "NZ", "IE"}
# Famous mid-size cities outside the English-speaking world that fall under the floor.
FORCE_INCLUDE = {
    ("Nice", "FR"), ("Cannes", "FR"), ("Bordeaux", "FR"), ("Lille", "FR"), ("Verona", "IT"), ("Pisa", "IT"),
    ("Salzburg", "AT"), ("Granada", "ES"), ("Bruges", "BE"), ("Ghent", "BE"), ("Heidelberg", "DE"),
    ("Kingston", "JM"), ("Nassau", "BS"), ("Montego Bay", "JM"), ("Cusco", "PE"), ("Cartagena", "CO"),
    ("Marseille", "FR"), ("Lyon", "FR"), ("Toulouse", "FR"), ("Florence", "IT"), ("Venice", "IT"),
    ("Seville", "ES"), ("Porto", "PT"), ("Kyoto", "JP"), ("Marrakesh", "MA"),
}
SINGLE_WORD_AMBIGUOUS_BELOW = 300000  # single-word city under this population => amb

CA_PROVINCES = {
    "01": "AB", "02": "BC", "03": "MB", "04": "NB", "05": "NL", "07": "NS",
    "08": "ON", "09": "PE", "10": "QC", "11": "SK", "12": "YT", "13": "NT", "14": "NU",
}
GB_REGIONS = {"ENG": "England", "SCT": "Scotland", "WLS": "Wales", "NIR": "Northern Ireland"}
COUNTRY_SHORT = {"United Kingdom": "UK", "United Arab Emirates": "UAE", "United States": "USA"}

US_STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa",
    "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
    "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
    "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire",
    "NJ": "New Jersey", "NM": "New Mexico", "NC": "North Carolina", "ND": "North Dakota",
    "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island",
    "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah",
    "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia",
    "WI": "Wisconsin", "WY": "Wyoming",
}
# "New York" (state) is handled by the city alias; Georgia/Washington are ambiguous.
STATE_ALIASES = {"California": ["Cali"]}
STATE_AMB = {"Georgia", "Washington", "Indiana"}
STATE_SKIP = {"New York"}

# Common English words / first names that are also place names (lowercase keys).
AMBIGUOUS = {
    "mobile", "reading", "nice", "phoenix", "orange", "buffalo", "lincoln", "jackson",
    "madison", "austin", "charlotte", "florence", "victoria", "sydney", "orlando", "raleigh",
    "savannah", "eugene", "chester", "hamilton", "kingston", "aurora", "mesa", "bath", "hope",
    "eden", "little rock", "cheyenne", "jordan", "china", "turkey", "chad", "mali", "niger",
    "oman", "guinea", "washington", "georgia", "indiana", "paradise", "providence", "concord",
    "independence", "normal", "surprise", "union", "marion", "troy", "warren", "dayton",
    "denton", "tyler", "dawson", "bend", "lima", "salem", "sandy", "cary", "ontario",
    "alexandria", "adelaide", "regina", "jasper", "clinton", "kent", "chelsea", "brighton",
    "lancaster", "carson", "irving", "arlington", "lafayette", "monroe", "newton", "bristol",
    "batman", "van", "natal", "kano", "aba", "jos", "ado", "tula", "gaya", "nara", "kota",
    "salvador", "sofia", "sale", "santos", "serra", "samba", "suez", "brest", "essen", "bari",
    "kira", "esna", "hisar", "oyo", "taiz", "warri", "kita", "geita", "guli", "oran", "jersey",
    "preston", "surrey", "guadalupe", "carrefour", "viana", "islington", "markham", "vaughan",
    "reunion", "orange county", "santa claus", "home", "love", "grand", "central", "river", "park",
}

# Hand aliases for major cities, keyed by (GeoNames asciiname, country code).
# Aliases that are all-caps abbreviations are automatically made case-sensitive.
CITY_ALIASES = {
    ("New York City", "US"): ["New York", "NYC", "the Big Apple", "Big Apple"],
    ("Los Angeles", "US"): ["LA", "L.A.", "City of Angels"],
    ("Atlanta", "US"): ["ATL"],
    ("Houston", "US"): ["H-Town", "Space City"],
    ("Chicago", "US"): ["Chi-Town", "Chitown", "Windy City"],
    ("Philadelphia", "US"): ["Philly"],
    ("Boston", "US"): ["Beantown"],
    ("Detroit", "US"): ["Motor City", "Motown"],
    ("Las Vegas", "US"): ["Vegas", "Sin City"],
    ("New Orleans", "US"): ["NOLA", "Big Easy"],
    ("San Francisco", "US"): ["Frisco", "San Fran", "SF"],
    ("Nashville", "US"): ["Music City"],
    ("Denver", "US"): ["Mile High City"],
    ("Miami", "US"): ["MIA"],
    ("Dallas", "US"): ["Big D"],
    ("Oklahoma City", "US"): ["OKC"],
    ("Kansas City", "US"): ["KC"],
    ("St. Louis", "US"): ["STL"],
    ("Portland", "US"): ["PDX"],
    ("Salt Lake City", "US"): ["SLC"],
    ("Baltimore", "US"): ["Charm City"],
    ("Seattle", "US"): ["SEA"],
    ("Toronto", "CA"): ["the 6ix", "T-Dot", "Tdot"],
    ("Montreal", "CA"): ["Montréal"],
    ("London", "GB"): ["Big Smoke"],
    ("Mumbai", "IN"): ["Bombay"],
    ("Kolkata", "IN"): ["Calcutta"],
    ("Chennai", "IN"): ["Madras"],
    ("Beijing", "CN"): ["Peking"],
    ("Ho Chi Minh City", "VN"): ["Saigon"],
    ("Kyiv", "UA"): ["Kiev"],
    ("Yangon", "MM"): ["Rangoon"],
    ("Istanbul", "TR"): ["Constantinople"],
    ("Rio de Janeiro", "BR"): ["Rio"],
    ("Mexico City", "MX"): ["CDMX"],
    ("Sao Paulo", "BR"): ["São Paulo"],
    ("Moscow", "RU"): ["Moskva"],
    ("Munich", "DE"): ["Muenchen"],
    ("Cologne", "DE"): ["Koeln"],
    ("Naples", "IT"): ["Napoli"],
    ("Rome", "IT"): ["Roma"],
    ("Venice", "IT"): ["Venezia"],
    ("Florence", "IT"): ["Firenze"],
    ("Milan", "IT"): ["Milano"],
    ("Vienna", "AT"): ["Wien"],
    ("Prague", "CZ"): ["Praha"],
    ("Copenhagen", "DK"): ["Kobenhavn"],
    ("Lisbon", "PT"): ["Lisboa"],
    ("Seville", "ES"): ["Sevilla"],
}
CITY_NAME_OVERRIDE = {
    ("Washington", "US", "DC"): ("Washington, D.C.", ["Washington DC", "DC", "D.C."], "Washington, DC"),
}
CITY_DISPLAY_OVERRIDE = {("New York City", "US"): "New York, NY"}
CITY_NAME_REPLACE = {("New York City", "US"): "New York City"}

COUNTRY_ALIASES = {
    "US": ["America", "USA", "U.S.A.", "U.S.", "the States"],
    "GB": ["Britain", "Great Britain", "UK", "U.K."],
    "NL": ["Holland"],
    "AE": ["UAE"],
    "CZ": ["Czech Republic"],
    "RU": ["Soviet Union"],
}
COUNTRY_SKIP = {"GE"}  # Georgia: the US state wins
COUNTRY_NAME_FIX = {"Myanmar [Burma]": "Myanmar"}
EXTRA_COUNTRIES = [  # constituent countries / common names
    ("England", [], "England"), ("Scotland", [], "Scotland"), ("Wales", [], "Wales"),
]
EXACT_ALIASES_EXTRA = {"the States", "Big D", "Big Easy"}  # mixed-case, need exact case

# (name, aliases, locality, kind, ambiguous)
L = []


def lm(kind, locality, *items):
    for it in items:
        if isinstance(it, str):
            name, aliases, amb = it, [], False
        else:
            name, aliases, amb = it[0], it[1], (it[2] if len(it) > 2 else False)
        L.append((name, aliases, locality, kind, amb))


# --- bridges
lm("bridge", "San Francisco", ("Golden Gate Bridge", ["Golden Gate"]), ("Bay Bridge", ["Oakland Bay Bridge"]))
lm("bridge", "New York", "Brooklyn Bridge", "Manhattan Bridge", "Williamsburg Bridge",
   "George Washington Bridge", "Verrazzano Bridge", "Queensboro Bridge", "Triborough Bridge")
lm("bridge", "London", "Tower Bridge", "London Bridge", "Waterloo Bridge", "Millennium Bridge",
   "Westminster Bridge", "Blackfriars Bridge")
lm("bridge", "Venice", "Rialto Bridge", "Bridge of Sighs")
lm("bridge", "Florence", "Ponte Vecchio")
lm("bridge", "Paris", "Pont Neuf", "Pont des Arts", "Pont Alexandre III")
lm("bridge", "Sydney", "Sydney Harbour Bridge")
lm("bridge", "Prague", "Charles Bridge")
lm("bridge", "Michigan", "Mackinac Bridge")
lm("bridge", "Memphis", "Hernando de Soto Bridge")
lm("bridge", "Pittsburgh", "Roberto Clemente Bridge")
lm("bridge", "Chicago", "Michigan Avenue Bridge")
lm("bridge", "Savannah", "Talmadge Bridge")
lm("bridge", "Seattle", "Aurora Bridge")
lm("bridge", "Portland", "Burnside Bridge")
lm("bridge", "Louisiana", "Lake Pontchartrain Causeway")
# --- streets and roads
lm("street", "New York", "Wall Street", "Fifth Avenue", "Park Avenue", "Madison Avenue", "Lexington Avenue",
   "Bleecker Street", "Delancey Street", "Canal Street", "Houston Street", "Lenox Avenue",
   "Eighth Avenue", "Seventh Avenue", ("Broadway", [], False), "Bowery", "Flatbush Avenue")
lm("street", "Los Angeles", "Sunset Boulevard", "Hollywood Boulevard", "Sunset Strip", "Mulholland Drive",
   "Rodeo Drive", "Melrose Avenue", "Crenshaw Boulevard", "Pacific Coast Highway", "Wilshire Boulevard",
   "Santa Monica Boulevard", "Ventura Boulevard", "Vine Street")
lm("street", "San Francisco", "Lombard Street", "Haight Street", "Fillmore Street",
   "Van Ness Avenue", "Embarcadero")
lm("street", "Memphis", "Beale Street", "Union Avenue")
lm("street", "New Orleans", "Bourbon Street", "Frenchmen Street", "Rampart Street")
lm("street", "Nashville", "Music Row", "Lower Broadway")
lm("street", "Chicago", "Michigan Avenue", "State Street", "Lake Shore Drive", "Magnificent Mile", "Rush Street")
lm("street", "Miami", "Ocean Drive", "Collins Avenue", "Biscayne Boulevard", "Calle Ocho", "Lincoln Road")
lm("street", "London", "Abbey Road", "Carnaby Street", "Oxford Street", "Baker Street", "Regent Street",
   "Fleet Street", "Downing Street", "Portobello Road", "Savile Row", "Piccadilly Circus",
   "Charing Cross Road", "Kings Road")
lm("street", "Liverpool", "Penny Lane", "Mathew Street", "Strawberry Field")
lm("street", "Paris", "Champs-Elysees", "Rue de Rivoli", "Boulevard Saint-Germain")
lm("street", "Las Vegas", "Las Vegas Strip", "Fremont Street")
lm("street", "United States", "Route 66", "Highway 61", "Blue Ridge Parkway")
lm("street", "Detroit", "Woodward Avenue", "8 Mile")
lm("street", "Washington, DC", "Pennsylvania Avenue", "K Street")
lm("street", "Boston", "Newbury Street", "Beacon Street", "Commonwealth Avenue")
lm("street", "Atlanta", "Peachtree Street", "Auburn Avenue")
lm("street", "Tokyo", "Takeshita Street")
# --- neighborhoods and boroughs
lm("neighborhood", "New York", ("Manhattan", []), ("Brooklyn", []), ("The Bronx", ["Bronx"]), ("Queens", [], True),
   ("Harlem", ["Spanish Harlem"]), ("Staten Island", []), ("Greenwich Village", []),
   ("Lower East Side", []), ("Upper East Side", []), ("Upper West Side", []), ("Hell's Kitchen", []),
   ("Tribeca", []), ("Bed-Stuy", ["Bedford-Stuyvesant"]), ("Coney Island", []), ("Williamsburg", [], True),
   ("Washington Heights", []), ("East Village", []), ("Alphabet City", []), ("Flatbush", []),
   ("Astoria", [], True))
lm("neighborhood", "Los Angeles", ("Hollywood", []), ("Venice Beach", []), ("Malibu", []), ("Watts", [], True),
   ("Silver Lake", []), ("Echo Park", []), ("Laurel Canyon", []), ("Bel Air", ["Bel-Air"]), ("Skid Row", []),
   ("Hollywood Hills", []), ("South Central", ["South Central LA"]), ("East LA", ["East L.A."]))
lm("neighborhood", "San Francisco", ("Haight-Ashbury", ["Haight Ashbury"]), ("The Mission", ["Mission District"], True),
   ("Tenderloin", [], True), ("North Beach", []), ("Fisherman's Wharf", []), ("Castro", [], True),
   ("Fillmore", [], True), ("Hunters Point", []))
lm("neighborhood", "Chicago", ("Wrigleyville", []), ("Englewood", []), ("Wicker Park", []), ("Bronzeville", []),
   ("Chiraq", []))
lm("neighborhood", "London", ("Soho", [], True), ("Camden Town", []), ("Notting Hill", []),
   ("Brixton", []), ("Shoreditch", []), ("Piccadilly", []), ("Mayfair", []), ("East End", [], True),
   ("Hackney", []), ("Peckham", []), ("Whitechapel", []), ("Covent Garden", []), ("Soho Square", []),
   ("Trafalgar Square", []), ("Leicester Square", []), ("Kensington", []))
lm("neighborhood", "Paris", ("Montmartre", []), ("Le Marais", ["Marais"]), ("Latin Quarter", []), ("Pigalle", []),
   ("Left Bank", [], True))
lm("neighborhood", "Miami", ("South Beach", []), ("Little Havana", []), ("Wynwood", []), ("Liberty City", []),
   ("Coconut Grove", []), ("Overtown", []))
lm("neighborhood", "New Orleans", ("French Quarter", []), ("Treme", []), ("Garden District", []),
   ("Ninth Ward", ["Lower Ninth Ward", "9th Ward"]), ("Storyville", []))
lm("neighborhood", "Houston", ("Third Ward", ["3rd Ward"]), ("Fifth Ward", ["5th Ward"]))
lm("neighborhood", "Philadelphia", ("North Philly", []), ("West Philly", ["West Philadelphia"]), ("South Philly", []))
lm("neighborhood", "Oakland", ("East Oakland", []), ("West Oakland", []))
lm("neighborhood", "Tokyo", ("Shibuya", []), ("Shinjuku", []), ("Harajuku", []), ("Roppongi", []), ("Akihabara", []))
lm("neighborhood", "Rio de Janeiro", ("Copacabana", []), ("Ipanema", []))
lm("neighborhood", "Havana", ("Vedado", []))
lm("region", "California", ("San Francisco Bay Area", ["the Bay", "Bay Area", "the Bay Area"]),
   ("Silicon Valley", []), ("Napa Valley", []), ("Inland Empire", []), ("San Fernando Valley", []))
lm("region", "United States", ("Dirty South", ["the Dirty South"]), ("Midwest", ["the Midwest"]),
   ("Deep South", ["the Deep South"]), ("East Coast", ["the East Coast"]), ("West Coast", ["the West Coast"]),
   ("Appalachia", []), ("Great Plains", []), ("Rust Belt", []), ("Bible Belt", []), ("Mississippi Delta", []),
   ("Hamptons", ["the Hamptons"]), ("Jersey Shore", []), ("Florida Keys", []), ("Outer Banks", []),
   ("New England", []))
# --- arenas, stadiums, venues
lm("arena", "New York", "Madison Square Garden", "Yankee Stadium", "Shea Stadium", "Barclays Center",
   "Radio City Music Hall", "Apollo Theater", "Carnegie Hall", "Citi Field", "Lincoln Center", "CBGB",
   "Studio 54", "Webster Hall", "Bowery Ballroom", "Hammerstein Ballroom")
lm("arena", "Los Angeles", "Staples Center", "Crypto.com Arena", "Dodger Stadium", "Hollywood Bowl", "Rose Bowl",
   ("The Forum", [], True), "Whisky a Go Go", "Troubadour", "Roxy Theatre", "Sofi Stadium", "Greek Theatre")
lm("arena", "Chicago", "Wrigley Field", "Soldier Field", "United Center", "Chicago Stadium", "Comiskey Park",
   "Aragon Ballroom", "Riviera Theatre")
lm("arena", "Boston", "Fenway Park", "TD Garden", "Boston Garden")
lm("arena", "San Francisco", "Chase Center", "Candlestick Park", "Oracle Park", "Fillmore West", "Winterland",
   "Oracle Arena", "Oakland Coliseum")
lm("arena", "Colorado", "Red Rocks")
lm("arena", "London", "Wembley Stadium", "Wembley", "Royal Albert Hall", "Abbey Road Studios", "Hammersmith Apollo",
   "Brixton Academy", "O2 Arena", "Twickenham", "Wimbledon", "Lord's Cricket Ground", "Emirates Stadium",
   "Stamford Bridge", "Marquee Club", "Ronnie Scott's", "Cavern Club")
lm("arena", "Liverpool", "Anfield", "Cavern Club")
lm("arena", "Manchester", "Old Trafford", "Etihad Stadium")
lm("arena", "Barcelona", "Camp Nou")
lm("arena", "Madrid", "Santiago Bernabeu", "Bernabeu")
lm("arena", "Rio de Janeiro", "Maracana")
lm("arena", "Nashville", "Grand Ole Opry", "Ryman Auditorium", "Bridgestone Arena", "Bluebird Cafe")
lm("arena", "Atlanta", "State Farm Arena", "Fox Theatre", "Mercedes-Benz Stadium", "Georgia Dome")
lm("arena", "Detroit", "Joe Louis Arena", "Little Caesars Arena", "Ford Field", "Comerica Park", "Tiger Stadium", "Cobo Hall")
lm("arena", "Dallas", "American Airlines Center", "AT&T Stadium", "Cotton Bowl")
lm("arena", "Houston", "Toyota Center", "Minute Maid Park", "NRG Stadium", "Astrodome")
lm("arena", "Miami", "American Airlines Arena", "Kaseya Center", "Hard Rock Stadium", "Orange Bowl")
lm("arena", "Philadelphia", "Wells Fargo Center", "Citizens Bank Park", "Lincoln Financial Field")
lm("arena", "Las Vegas", "T-Mobile Arena", "MGM Grand", "Caesars Palace", "Bellagio", "Mandalay Bay")
lm("arena", "Austin", "Zilker Park", "Stubb's")
lm("arena", "Memphis", "Graceland", "Sun Studio", "FedExForum")
lm("arena", "Washington, DC", "Capital One Arena", "Verizon Center", "Lincoln Memorial", "Washington Monument", "Kennedy Center")
lm("arena", "New York", "Woodstock")
lm("arena", "Pasadena", "Rose Bowl Stadium")
lm("arena", "California", "Coachella")
# --- other landmarks
lm("landmark", "New York", "Statue of Liberty", "Empire State Building", "Times Square", "Central Park",
   "Ellis Island", "Grand Central Station", "Grand Central Terminal", "Penn Station", "Chrysler Building",
   "Rockefeller Center", "Twin Towers", "World Trade Center", "Lincoln Tunnel", "Holland Tunnel",
   "Staten Island Ferry", "High Line", "Washington Square Park", "Union Square", "Battery Park", "Rikers Island",
   "Prospect Park", "Coney Island Boardwalk", "Sing Sing")
lm("landmark", "Paris", "Eiffel Tower", "Notre Dame", "Louvre", "Arc de Triomphe", "Sacre-Coeur", "Moulin Rouge",
   "Versailles", "Place de la Concorde", "Seine")
lm("landmark", "London", "Big Ben", "Buckingham Palace", "Westminster Abbey", "Tower of London", "London Eye",
   "Thames", "Houses of Parliament", "St. Paul's Cathedral", "Trafalgar")
lm("landmark", "San Francisco", "Alcatraz", "Coit Tower", "Golden Gate Park", "Pier 39", "Transamerica Pyramid",
   "Ghirardelli Square", "Twin Peaks")
lm("landmark", "Los Angeles", "Walk of Fame", "Griffith Observatory", "Hollywood Sign", "Santa Monica Pier",
   "Chateau Marmont", "Capitol Records Building", "Griffith Park", "Dolby Theatre", "Grauman's Chinese Theatre")
lm("landmark", "Chicago", "Willis Tower", "Sears Tower", "Navy Pier", "Cloud Gate", "Millennium Park",
   "Lake Michigan", "Wrigley Building")
lm("landmark", "United States", "Grand Canyon", "Niagara Falls", "Mount Rushmore", "Yosemite", "Yellowstone",
   "Death Valley", "Mojave Desert", "Mississippi River", "Rocky Mountains", "Appalachian Mountains",
   "Blue Ridge Mountains", "Smoky Mountains", "Great Smoky Mountains", "Lake Tahoe", "Big Sur", "Joshua Tree",
   "Monument Valley", "Painted Desert", "Golden State", "Rio Grande", "Cape Cod", "Martha's Vineyard", "Capitol Hill", "Pentagon", "Pearl Harbor", "Area 51", "Alamo", "The Alamo")
lm("landmark", "Italy", "Colosseum", "Vatican", "Trevi Fountain", "Leaning Tower of Pisa", "Spanish Steps",
   "Amalfi Coast", "Lake Como", "Sistine Chapel", "Pompeii", "Tuscany")
lm("landmark", "Asia", "Great Wall of China", "Taj Mahal", "Forbidden City", "Mount Fuji", "Angkor Wat",
   "Ganges", "Himalayas", "Mount Everest", "Tiananmen Square", "Red Square", "Kremlin")
lm("landmark", "Elsewhere", "Sagrada Familia", "Machu Picchu", "Christ the Redeemer", "Sugarloaf Mountain",
   "Table Mountain", "Victoria Falls", "Sphinx", "Pyramids of Giza", "Giza", "Sahara", "Serengeti", "Kilimanjaro",
   "Big Island", "Waikiki", "Diamond Head", "Bondi Beach", "Uluru", "Ayers Rock", "Great Barrier Reef",
   "Acropolis", "Parthenon", "Stonehenge", "Blarney Stone", "Cliffs of Moher", "Loch Ness", "Hadrian's Wall",
   "Brandenburg Gate", "Berlin Wall", "Checkpoint Charlie", "Reeperbahn", "Red Light District", "Hagia Sophia", "Blue Mosque", "Wailing Wall", "Western Wall", "Dead Sea", "Sea of Galilee", "Mount Sinai")


# ---------------------------------------------------------------- helpers

def norm_key(text: str) -> str:
    s = unicodedata.normalize("NFD", text)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " ".join(re.findall(r"[0-9A-Za-z]+", s.lower()))


def is_latin(text: str) -> bool:
    for c in unicodedata.normalize("NFD", text):
        if ord(c) > 0x024F and not unicodedata.combining(c):
            return False
    return True


def download(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    print(f"downloading {url}", file=sys.stderr)
    req = urllib.request.Request(url, headers={"User-Agent": "afterglow-places-builder"})
    with urllib.request.urlopen(req, timeout=120) as r:
        dest.write_bytes(r.read())
    return dest


def load_sources(cache: Path):
    cache.mkdir(parents=True, exist_ok=True)
    zpath = download(GEONAMES + "cities15000.zip", cache / "cities15000.zip")
    cpath = download(GEONAMES + "countryInfo.txt", cache / "countryInfo.txt")
    with zipfile.ZipFile(zpath) as z:
        raw = z.read("cities15000.txt").decode("utf-8")
    cities = [line.split("\t") for line in raw.splitlines() if line]
    countries = {}
    for line in cpath.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        f = line.split("\t")
        countries[f[0]] = {"name": f[4], "pop": int(f[7] or 0)}
    return cities, countries


def country_label(cc, countries):
    n = countries.get(cc, {}).get("name", cc)
    n = COUNTRY_NAME_FIX.get(n, n)
    return COUNTRY_SHORT.get(n, n)


def build(cities, countries, us_ca_min, other_min):
    entries = []  # ordered by priority; first claimant of a key wins
    seen = set()

    def add(entry, extra_keys=()):
        keys = [norm_key(entry["name"])] + [norm_key(a) for a in entry.get("aliases", [])]
        if not keys[0] or keys[0] in seen:
            return False
        kept = []
        for a in entry.get("aliases", []):
            k = norm_key(a)
            if k and k not in seen and k != keys[0] and k not in (norm_key(x) for x in kept):
                kept.append(a)
        entry["aliases"] = kept
        if not kept:
            del entry["aliases"]
        seen.add(keys[0])
        seen.update(norm_key(a) for a in kept)
        # exact-case phrases: all-caps abbreviations and explicitly mixed-case ones
        exact = []
        for p in [entry["name"]] + kept:
            letters = re.sub(r"[^A-Za-z]", "", p)
            if (letters and letters.isupper() and len(letters) <= 4) or p in EXACT_ALIASES_EXTRA or p == "the Bay":
                exact.append(p)
        if exact:
            entry["exact"] = exact
        entries.append(entry)
        return True

    # 1. hand-made landmarks and regions
    for name, aliases, locality, kind, amb in L:
        e = {"name": name, "display": f"{name}, {locality}" if locality != "Elsewhere" else name,
             "kind": kind}
        if aliases:
            e["aliases"] = list(aliases)
        if amb:
            e["amb"] = 1
        add(e)

    # 2. major cities with hand aliases come first so that e.g. "New York" and "LA" resolve to the city
    prepared = []
    for r in cities:
        fcode = r[7]
        if fcode == "PPLX" or fcode.startswith("PPLQ") or fcode == "PPLW":
            continue
        cc, pop = r[8], int(r[14] or 0)
        if (r[2], cc) in FORCE_INCLUDE:
            floor = 0
        elif cc in ("US", "CA"):
            floor = us_ca_min
        elif cc in ENGLISH_COUNTRIES:
            floor = min(ENGLISH_MIN_POP, other_min)
        elif fcode == "PPLC":
            floor = CAPITAL_MIN_POP
        else:
            floor = other_min
        if pop < floor:
            continue
        name = r[1] if is_latin(r[1]) else r[2]
        ascii_name = r[2]
        admin1 = r[10]
        if cc == "US":
            suffix = admin1
        elif cc == "CA":
            suffix = CA_PROVINCES.get(admin1, "Canada")
        elif cc == "GB":
            suffix = GB_REGIONS.get(admin1, "UK")
        else:
            suffix = country_label(cc, countries)
        weight = pop * (2 if cc == "US" else 1)
        prepared.append((weight, name, ascii_name, cc, admin1, suffix, pop, fcode))
    prepared.sort(key=lambda t: -t[0])

    hand = []
    rest = []
    for p in prepared:
        weight, name, ascii_name, cc, admin1, suffix, pop, fcode = p
        if (ascii_name, cc) in CITY_ALIASES or (name, cc, admin1) in CITY_NAME_OVERRIDE:
            hand.append(p)
        else:
            rest.append(p)

    def make_city(p):
        weight, name, ascii_name, cc, admin1, suffix, pop, fcode = p
        aliases = list(CITY_ALIASES.get((ascii_name, cc), []))
        display = f"{name}, {suffix}"
        if (name, cc, admin1) in CITY_NAME_OVERRIDE:
            name, extra, display = CITY_NAME_OVERRIDE[(name, cc, admin1)]
            aliases += extra
        display = CITY_DISPLAY_OVERRIDE.get((ascii_name, cc), display)
        if name.startswith("St. "):
            aliases.append("Saint " + name[4:])
        elif name.startswith("Saint "):
            aliases.append("St. " + name[6:])
        e = {"name": name, "display": display, "kind": "city"}
        if aliases:
            e["aliases"] = aliases
        single = len(norm_key(name).split()) == 1
        if norm_key(name) in AMBIGUOUS or (single and pop < SINGLE_WORD_AMBIGUOUS_BELOW):
            e["amb"] = 1
        return e

    for p in hand:
        add(make_city(p))

    # 3. states, 4. countries (before the remaining cities so they win key collisions)
    for ab, st in US_STATES.items():
        if st in STATE_SKIP:
            continue
        e = {"name": st, "display": st, "kind": "state"}
        al = STATE_ALIASES.get(st)
        if al:
            e["aliases"] = list(al)
        if st in STATE_AMB:
            e["amb"] = 1
        add(e)
    for cc, c in sorted(countries.items(), key=lambda kv: -kv[1]["pop"]):
        if cc in COUNTRY_SKIP:
            continue
        name = COUNTRY_NAME_FIX.get(c["name"], c["name"])
        e = {"name": name, "display": name, "kind": "country"}
        al = COUNTRY_ALIASES.get(cc)
        if al:
            e["aliases"] = list(al)
        if norm_key(name) in AMBIGUOUS:
            e["amb"] = 1
        add(e)
    for name, al, disp in EXTRA_COUNTRIES:
        e = {"name": name, "display": disp, "kind": "country"}
        if al:
            e["aliases"] = al
        add(e)

    for p in rest:
        add(make_city(p))
    return entries


def serialize(entries) -> str:
    meta = {
        "version": 1,
        "attribution": ATTRIBUTION,
        "source": "GeoNames cities15000 + countryInfo; hand-curated landmarks",
        "count": len(entries),
    }
    lines = [json.dumps(e, ensure_ascii=False, separators=(",", ":")) for e in entries]
    return (
        '{"meta":' + json.dumps(meta, ensure_ascii=False, separators=(",", ":"))
        + ',"places":[\n' + ",\n".join(lines) + "\n]}\n"
    )


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--cache", type=Path, default=Path(tempfile.gettempdir()) / "afterglow_geonames")
    ap.add_argument("--max-bytes", type=int, default=1_400_000)
    args = ap.parse_args(argv)

    cities, countries = load_sources(args.cache)
    us_ca, other = US_CA_MIN_POP, OTHER_MIN_POP
    while True:
        entries = build(cities, countries, us_ca, other)
        text = serialize(entries)
        size = len(text.encode("utf-8"))
        if size <= args.max_bytes:
            break
        other = int(other * 1.25)
        us_ca = int(us_ca * 1.15)
        print(f"{size} bytes too large; raising thresholds to {us_ca}/{other}", file=sys.stderr)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {args.out} ({size} bytes, {len(entries)} places, thresholds {us_ca}/{other})")


if __name__ == "__main__":
    main()
