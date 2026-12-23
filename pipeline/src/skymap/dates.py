"""Read the days and the city of an event from the title of its proceedings."""

import re
from dataclasses import dataclass
from datetime import date

EPOCH = date(1960, 1, 1)

MONTHS = {
    name: number
    for number, names in enumerate(
        "january jan|february feb|march mar|april apr|may|june jun|july jul|august aug|"
        "september sept sep|october oct|november novemer nov|december dec".split("|"),
        start=1,
    )
    for name in names.split()
}
_MONTH = "(?P<{}>" + "|".join(sorted(MONTHS, key=len, reverse=True)) + r")\b\.?"
_DAY = r"(?P<{}>[0-3]?\d)(?:st|nd|rd|th)?(?![\d:])"
_YEAR = r"(?:19|20)\d\d"
_COMMA_YEAR = rf"(?:\s*[,.]?\s*{_YEAR})?"
_TO = r"\s*(?:-|/|to|and|through|&)\s*"


def _pattern(text: str, *names: str) -> re.Pattern:
    parts = iter(names)
    text = re.sub("MONTH|DAY", lambda m: (_MONTH if m[0] == "MONTH" else _DAY).format(next(parts)), text)
    return re.compile(rf"(?<!\w){text}{_COMMA_YEAR}", re.IGNORECASE)


# From the most specific form to the least: "May 4 - June 2, 2013" must not be read as "May 4".
_FORMS = [
    _pattern(rf"MONTH\s+DAY{_COMMA_YEAR}{_TO}MONTH\s+DAY", "month1", "day1", "month2", "day2"),
    _pattern(rf"DAY\s+MONTH{_COMMA_YEAR}{_TO}DAY\s+MONTH", "day1", "month1", "day2", "month2"),
    _pattern(rf"DAY\s+MONTH{_COMMA_YEAR}{_TO}MONTH\s+DAY", "day1", "month1", "month2", "day2"),
    _pattern(rf"MONTH\s+DAY{_COMMA_YEAR}{_TO}DAY\s+MONTH", "month1", "day1", "day2", "month2"),
    _pattern(rf"MONTH,?\s+DAY{_TO}DAY", "month1", "day1", "day2"),
    _pattern(rf"DAY{_TO}DAY\s+(?:of\s+)?MONTH", "day1", "day2", "month1"),
    _pattern(r"MONTH\s+DAY", "month1", "day1"),
    _pattern(r"DAY\s+(?:of\s+)?MONTH", "day1", "month1"),
]
_MONTH_ONLY = re.compile(rf"(?<!\w){_MONTH.format('month1')}\s*,?\s*{_YEAR}", re.IGNORECASE)


@dataclass(frozen=True)
class Event:
    """When and where a volume's event took place. `exact` is false when the days are not known."""

    start: date
    end: date
    exact: bool
    city: str = ""


def to_days(day: date) -> int:
    return (day - EPOCH).days


def from_days(days: int) -> date:
    return date.fromordinal(EPOCH.toordinal() + days)


def whole_year(year: int, city: str = "") -> Event:
    return Event(date(year, 1, 1), date(year, 12, 31), False, city)


def _last_day(year: int, month: int) -> date:
    following = date(year + month // 12, month % 12 + 1, 1)
    return date.fromordinal(following.toordinal() - 1)


def title_years(title: str) -> set[int]:
    """The years a title gives for its event: those printed with the days, or else any year it prints."""
    title = _clean(title)
    for form in _FORMS:
        found = form.search(title)
        if found and (years := re.findall(rf"(?<!\d){_YEAR}(?!\d)", found[0])):
            return {int(year) for year in years}
    full = {int(year) for year in re.findall(rf"(?<!\d){_YEAR}(?!\d)", title)}
    short = {int(year) for year in re.findall(r"'(\d\d)(?!\d)", title)}
    return full | {year + (2000 if year < 50 else 1900) for year in short}


def _clean(title: str) -> str:
    return re.sub(r"\s+", " ", title.replace("–", "-").replace("—", "-"))


def read_event(title: str, year: int) -> Event:
    """Take the month and days from the title. The year comes from DBLP's yearOfEvent."""
    title = _clean(title)
    for form in _FORMS:
        found = form.search(title)
        if not found:
            continue
        part = found.groupdict()
        month1 = MONTHS[part["month1"].lower()]
        month2 = MONTHS[(part.get("month2") or part["month1"]).lower()]
        try:
            start = date(year, month1, int(part["day1"]))
            end = date(year + (month2 < month1), month2, int(part.get("day2") or part["day1"]))
        except ValueError:
            continue
        if start <= end:
            return Event(start, end, True, read_city(title, found.start(), found.end()))
    found = _MONTH_ONLY.search(title)
    if found:
        month = MONTHS[found["month1"].lower()]
        city = read_city(title, found.start(), found.end())
        return Event(date(year, month, 1), _last_day(year, month), False, city)
    title = re.sub(rf"[\s,]*(?:{_YEAR})?[\s\].]*$", "", title)
    return whole_year(year, read_city(title, len(title), len(title)))


# A part of the title that contains one of these is not a place.
_NOT_A_PLACE = re.compile(
    r"\d|@|\b(?:proceedings|conference|workshops?|symposium|meeting|association|linguistics|volume|papers?|"
    r"track|demonstrations?|demos?|abstracts?|tutorial|session|companion|publication|adjunct|findings|"
    r"systems|computing|recognition|understanding|processing|language|learning|intelligence|statistics|"
    r"interaction|technology|technologies|research|retrieval|synthesis|acoustics|speech|interfaces|"
    r"universit(?!y park\b)\w*|univerity|mosteiro|stockholmsmässan|institute|"
    r"college(?! park| station)|school|academy|academia|hotel|hall|"
    r"center|centre|resort|palau|palace|palacio|convention|agro|westin|hyatt|held|chapter|"
    r"special interest|sigdat|services|software|"
    r"computers|accessibility|embodied|evaluation|resources|selected|online|virtual|hybrid|causality|"
    r"tasks?|main|industry|student|theory|horizon)\b|(?-i:\b(?:for|on)\b)",
    re.IGNORECASE,
)
_ONLINE = re.compile(r"\b(?:online|virtual)\b", re.IGNORECASE)
_ALSO_ONLINE = re.compile(r"\b(?:online|virtual)(?: event)?\s*(?:/|\+|and)\s*(?=[A-Z])", re.IGNORECASE)


def _places(text: str) -> list[str]:
    text = re.sub(r"\(.*?\)|\[.*?\]|[\[\]]", "", text)
    text = re.sub(r"(?i)\b(?:proceedings of an?|natural language) workshop held at\s+", ", ", text)
    text = re.sub(r"(?<=[a-z])(?=(?:Egypt|Japan|Republic of Korea)\b)", ", ", text)  # missing commas in DBLP
    text = re.sub(r"(?i)\b(?:virtual|hybrid|online)(?: event)?\s*(?:/|:|\+|and)\s*", "", text)
    text = re.sub(r"(?i)\s*(?:\+|and|&)\s*(?:virtual|online)(?: event| meeting)?\b", "", text)
    return [part.strip(" .-:;") for part in text.split(",")]


def read_city(title: str, start: int, end: int) -> str:
    """The place next to the date: the parts just before it, or else just after it."""
    before = []
    for part in reversed(_places(title[:start])):
        if not part:
            continue
        if _NOT_A_PLACE.search(part) or len(before) == 3 or len(part) > 40:
            break
        before.insert(0, part)
    after = []
    for part in _places(re.sub(r"^[\s,.\-]+", "", title[end:]).split(" - ")[0]):
        if not part or _NOT_A_PLACE.search(part) or len(after) == 3 or len(part) > 40:
            if after or not part:
                break
            continue
        after.append(part)
    city = ", ".join(before or after)
    # "Virtual Event, USA" names the country of the organisers, not a place where people met, but "Virtual and
    # Singapore" names both.
    if len(before or after) < 2 and _ONLINE.search(title) and not (city and _ALSO_ONLINE.search(title)):
        return "Online"
    return city
