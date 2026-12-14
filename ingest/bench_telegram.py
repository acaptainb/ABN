"""How well does the local model read driver chat? Invented conversations in Tajik, Russian, Uzbek and English with known answers.

  OLLAMA_MODEL=qwen3-vl:8b-instruct python -m ingest.bench_telegram [-v]

Run it after changing SYSTEM, SCHEMA or the model. "Found" = a fact of an accepted kind quoting the right message. "Wrong" = anything else
it proposed after the code checks; a person has to reject those by hand.
"""
from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timedelta, timezone

from .ai_client import structured
from .telegram_brain import SCHEMA, SYSTEM, check, question
from .timezones import CENTRAL

# (messages, [(message number, accepted kinds, amount or None)])
CASES = [
    (["Салом, мошинаи 104 шинааш таркид дар I-80, миля 212. Чӣ кор кунам?", "Ҳозир сервис меёбем", "Сервис омад, $385 гуфт"], [(1, "breakdown", None), (3, "repair_cost", 385)]),
    (["Салом алейкум ҳама", "Ваалейкум ассалом", "Хубед?", "Шукр"], []),
    (["Бародар, дар склад 4 соат шуд мунтазирам, ҳанӯз бор накарданд", "Вақти омаданатро нависон"], [(1, "detention delay", None)]),
    (["Man 2 soat late meshavam, trafik ziyod dar Chicago", "Ok broker ba megum"], [(1, "delay", None)]),
    (["Ба ман аванс 500 доллар лозим, пагоҳ", "Хуб, мефиристам"], [(1, "money", 500)]),
    (["Завтра хочу домой, с 20 по 25 декабря. Жена болеет", "Понял, посмотрим"], [(1, "days_off", None)]),
    (["Check engine загорелся на 107, мощность упала", "Останови и позвони механику"], [(1, "breakdown", None)]),
    (["Fuel card declined at Pilot in Joliet", "try again now", "ok works"], [(1, "fuel", None)]),
    (["DOT меня остановил на весах, level 2, всё чисто", "Молодец"], [(1, "ticket", None)]),
    (["Бор расондам, BOL имзо шуд", "Раҳмат 👍"], [(1, "load_status", None)]),
    (["Ин ҷо дарвозаи 3 аз паси бино, соати 15:00 баста мешавад. Lumper 180 доллар мегиранд"], [(1, "facility", 180)]),
    (["Задел столб на парковке, бампер треснул. Никто не пострадал", "Фото скинь"], [(1, "accident", None)]),
    (["Who is taking the Dallas load?", "Not me", "I will check tomorrow"], []),
    (["Рефрижератор кор намекунад, температура 45 шуд, бояд -10 бошад!!", "Ба broker занг зан"], [(1, "breakdown", None)]),
    (["Поменял масло на TA, 420 долларов, чек отправил"], [(1, "repair_cost", 420)]),
    (["Ҳаво бад, барф, роҳ баста. То пагоҳ меистам"], [(1, "delay", None)]),
    (["happy birthday bro", "🎉🎉", "раҳмат ака"], []),
    (["Maoshimdan nega 300 dollar ushlab qoldingiz?", "Trailer depozit uchun"], [(1, "money", 300)]),
    (["Got a ticket in Ohio, overweight, 215 dollars", "send photo"], [(1, "ticket", 215)]),
    (["Паркинг дар Petro пур аст, ҷои дигар меҷӯям", "Ok"], []),
]


def main() -> int:
    verbose = "-v" in sys.argv
    want = found = wrong = amounts = amounts_ok = 0
    began = time.monotonic()
    for messages, expected in CASES:
        at = datetime.now(timezone.utc) - timedelta(days=1)
        talk = [{"id": i, "text": t, "sent_at": at + timedelta(minutes=i), "who": "Firdavs" if i % 2 else "Dispatch", "role": "driver" if i % 2 else "office", "unit_no": None, "load_ref": None, "truck_id": None,
                 "load_id": None, "person_id": None, "ignored": False, "media": None} for i, t in enumerate(messages, 1)]
        answer = structured(SYSTEM, question(talk, CENTRAL), SCHEMA, [])[0]["facts"]
        rows = [r for x in answer if (r := check(x, talk, {"104": 1, "107": 2})[0])]
        left = list(rows)
        for n, kinds, amount in expected:
            want += 1
            hit = next((r for r in left if r["message"] == n and r["kind"] in kinds.split()), None)
            if hit:
                found += 1
                left.remove(hit)
            if amount:
                amounts += 1
                amounts_ok += any(r["message"] == n and r["amount_cents"] == amount * 100 for r in rows)
        wrong += len(left)
        if verbose:
            print(json.dumps({"chat": messages, "answer": [{k: r[k] for k in ("message", "kind", "summary", "amount_cents")} for r in rows], "dropped": len(answer) - len(rows), "wrong": len(left)}, ensure_ascii=False))
    print(json.dumps({"facts": want, "found": found, "wrong": wrong, "amounts": amounts, "amounts_right": amounts_ok, "seconds_each": round((time.monotonic() - began) / len(CASES), 1)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
