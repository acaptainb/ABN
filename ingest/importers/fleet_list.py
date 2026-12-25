"""Bulk fleet onboarding / update from a 3-sheet Excel workbook (.xlsx): Trucks, Drivers, Trailers.

Preview runs the real validation and SQL writes inside a savepoint/transaction and rolls it back.
Commit is all-or-nothing: any problem rolls back everything. Runs as the signed-in user under RLS.
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path

from psycopg import Connection, errors as pg_errors

from ..common import CENTRAL, RowError, last4, norm, parse_date

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_SHEETS = 20
MAX_ROWS_PER_SHEET = 5000
MAX_COLS_PER_SHEET = 50
OVERRIDE_REASON = "From the fleet list"

# Exact template headers (used by "Download empty sheet")
TRUCK_HEADERS = [
    "Truck number*",
    "Company*",
    "Owned by*",
    "Tank size, both tanks (gal)*",
    "In service since*",
    "VIN",
    "Year",
    "Make",
    "Model",
    "Plate",
    "Plate state",
    "Registration expires",
    "Insurance expires",
    "Yearly inspection due",
    "Panda ELD device ID",
    "Toll tag number",
    "TCS card, last 4",
    "Mudflap card, last 4",
    "Notes",
]

DRIVER_HEADERS = [
    "Full name*",
    "Company*",
    "Type*",
    "Truck number now*",
    "Solo or team*",
    "On this truck since*",
    "How paid*",
    "Pay amount (30 = 30%, 0.65 = 65 cents a mile)*",
    "Hire date*",
    "Other spellings of the name",
    "Phone",
    "CDL state",
    "CDL expires",
    "Medical card expires",
    "Notes",
]

TRAILER_HEADERS = [
    "Trailer number*",
    "Type*",
    "Owned by*",
    "Usually on truck",
    "Plate",
    "Registration expires",
    "Yearly inspection expires",
]

# Flexible header aliases so both template headers and plain headers work
TRUCK_ALIASES = {
    "unit_no": ["Truck number*", "Truck number", "Unit number", "Unit #", "Truck #"],
    "company": ["Company*", "Company"],
    "ownership": ["Owned by* (Company | Owner-operator)", "Owned by*", "Owned by", "Ownership"],
    "tank_capacity_gal": ["Tank size, both tanks (gal)*", "Tank size, both tanks (gal)", "Tank size", "Tank capacity (gal)"],
    "in_service_date": ["In service since*", "In service since", "In service", "In service date"],
    "vin": ["VIN"],
    "year": ["Year"],
    "make": ["Make"],
    "model": ["Model"],
    "plate": ["Plate"],
    "plate_state": ["Plate state"],
    "registration_expires": ["Registration expires"],
    "insurance_expires": ["Insurance expires"],
    "inspection_expires": ["Yearly inspection due", "Annual inspection due", "Inspection expires"],
    "eld_device_id": ["Panda ELD device ID", "ELD device ID"],
    "toll_transponder": ["Toll tag number", "Toll transponder"],
    "tcs_last4": ["TCS card, last 4", "TCS card"],
    "mudflap_last4": ["Mudflap card, last 4", "Mudflap card"],
    "notes": ["Notes"],
}
TRUCK_REQUIRED = ["unit_no", "company", "ownership", "tank_capacity_gal", "in_service_date"]
TRUCK_LABELS = {
    "unit_no": "Truck number",
    "company": "Company",
    "ownership": "Owned by",
    "tank_capacity_gal": "Tank size, both tanks (gal)",
    "in_service_date": "In service since",
}

DRIVER_ALIASES = {
    "full_name": ["Full name*", "Full name", "Name"],
    "company": ["Company*", "Company"],
    "role": ["Type* (Company driver | Owner-operator)", "Type*", "Type", "Role"],
    "truck_no": ["Truck number now*", "Truck number now", "Truck number", "Truck"],
    "solo_team": ["Solo or team* (Solo | Team)", "Solo or team*", "Solo or team", "Seat"],
    "truck_since": ["On this truck since*", "On this truck since", "Start date"],
    "how_paid": ["How paid* (Percent of load | Per mile | Per load)", "How paid*", "How paid", "Pay type"],
    "pay_amount": [
        "Pay amount (30 = 30%, 0.65 = 65 cents a mile)*",
        "Pay amount (30 = 30%, 0.65 = 65 cents a mile)",
        "Pay amount*",
        "Pay amount",
    ],
    "hire_date": ["Hire date*", "Hire date"],
    "aliases": ["Other spellings of the name", "Other spellings", "Aliases"],
    "phone": ["Phone"],
    "license_state": ["CDL state"],
    "license_expires": ["CDL expires"],
    "medical_card_expires": ["Medical card expires"],
    "notes": ["Notes"],
}
DRIVER_REQUIRED = [
    "full_name", "company", "role", "truck_no", "solo_team",
    "truck_since", "how_paid", "pay_amount", "hire_date",
]
DRIVER_LABELS = {
    "full_name": "Full name",
    "company": "Company",
    "role": "Type",
    "truck_no": "Truck number now",
    "solo_team": "Solo or team",
    "truck_since": "On this truck since",
    "how_paid": "How paid",
    "pay_amount": "Pay amount",
    "hire_date": "Hire date",
}

TRAILER_ALIASES = {
    "number": ["Trailer number*", "Trailer number", "Number"],
    "type": ["Type* (Reefer | Dry van | Other)", "Type*", "Type"],
    "owned_by": ["Owned by* (Company | Owner-operator | Leased)", "Owned by*", "Owned by", "Ownership"],
    "truck_no": ["Usually on truck", "Truck"],
    "license_plate": ["Plate", "License plate"],
    "registration_expires": ["Registration expires"],
    "inspection_expires": ["Yearly inspection expires", "Annual inspection expires", "Yearly inspection due"],
}
TRAILER_REQUIRED = ["number", "type", "owned_by"]
TRAILER_LABELS = {
    "number": "Trailer number",
    "type": "Type",
    "owned_by": "Owned by",
}


def build_template_bytes(conn: Connection | None = None) -> bytes:
    """Create the empty 3-sheet .xlsx template with dropdowns for choice columns."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.datavalidation import DataValidation

    wb = Workbook()
    header_fill = PatternFill(start_color="1F2937", end_color="1F2937", fill_type="solid")
    header_font = Font(bold=True, color="F9FAFB", size=11)

    company_list: str | None = None
    if conn is not None:
        rows = conn.execute("select short_name from entities where active order by id").fetchall()
        names = [r["short_name"] for r in rows if r["short_name"] and "," not in r["short_name"] and '"' not in r["short_name"]]
        joined = ",".join(names)
        if names and len(joined) <= 230:
            company_list = f'"{joined}"'

    def setup_sheet(ws, headers: list[str], text_cols: set[int], date_cols: set[int],
                    dropdowns: dict[int, tuple[str, bool]]):
        ws.append(headers)
        ws.freeze_panes = "A2"
        for idx, title in enumerate(headers, start=1):
            cell = ws.cell(row=1, column=idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(vertical="center")
            col_letter = get_column_letter(idx)
            ws.column_dimensions[col_letter].width = max(18, min(len(title) + 4, 44))
            if idx in text_cols:
                for r in range(2, 501):
                    ws.cell(row=r, column=idx).number_format = "@"
            elif idx in date_cols:
                for r in range(2, 501):
                    ws.cell(row=r, column=idx).number_format = "mm/dd/yyyy"
        ws.row_dimensions[1].height = 24
        for idx, (formula, strict) in dropdowns.items():
            dv = DataValidation(
                type="list",
                formula1=formula,
                allow_blank=True,
                errorStyle="stop" if strict else "information",
            )
            ws.add_data_validation(dv)
            col_letter = get_column_letter(idx)
            dv.add(f"{col_letter}2:{col_letter}500")

    ws_trucks = wb.active
    ws_trucks.title = "Trucks"
    truck_dd: dict[int, tuple[str, bool]] = {3: ('"Company,Owner-operator"', True)}
    if company_list:
        truck_dd[2] = (company_list, False)
    setup_sheet(
        ws_trucks,
        TRUCK_HEADERS,
        text_cols={1, 6, 10, 11, 15, 16, 17, 18},
        date_cols={5, 12, 13, 14},
        dropdowns=truck_dd,
    )

    ws_drivers = wb.create_sheet("Drivers")
    driver_dd: dict[int, tuple[str, bool]] = {
        3: ('"Company driver,Owner-operator"', True),
        5: ('"Solo,Team"', True),
        7: ('"Percent of load,Per mile,Per load"', True),
    }
    if company_list:
        driver_dd[2] = (company_list, False)
    setup_sheet(
        ws_drivers,
        DRIVER_HEADERS,
        text_cols={4, 11, 12},
        date_cols={6, 9, 13, 14},
        dropdowns=driver_dd,
    )

    ws_trailers = wb.create_sheet("Trailers")
    setup_sheet(
        ws_trailers,
        TRAILER_HEADERS,
        text_cols={1, 4, 5},
        date_cols={6, 7},
        dropdowns={
            2: ('"Reefer,Dry van,Other"', True),
            3: ('"Company,Owner-operator,Leased"', True),
        },
    )

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


@dataclass
class Problem:
    sheet: str
    row: int
    message: str

    def as_dict(self) -> dict:
        return {"sheet": self.sheet, "row": self.row, "message": self.message}


@dataclass
class _State:
    problems: list[Problem] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def problem(self, sheet: str, row: int, text: str) -> None:
        self.problems.append(Problem(sheet=sheet, row=row, message=f"{sheet}, row {row}: {text}"))


def _str(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    s = str(v).strip()
    return s if s != "" else None


def _unit_str(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, int):
        return str(v)
    s = str(v).strip()
    return s if s != "" else None


def _map_row1(header_row: list, aliases: dict[str, list[str]]) -> dict[str, int | None]:
    cells = [norm(c) for c in header_row]
    cols: dict[str, int | None] = {}
    for key, al in aliases.items():
        idx = None
        for a in al:
            na = norm(a)
            if na in cells:
                idx = cells.index(na)
                break
        cols[key] = idx
    return cols


def _cell(row: list, cols: dict[str, int | None], key: str):
    i = cols.get(key)
    if i is None or i >= len(row):
        return None
    return row[i]


def _parse_date_cell(v, sheet: str, row: int, label: str, st: _State) -> date | None:
    if v is None or str(v).strip() == "":
        return None
    try:
        d = parse_date(v)
        if d is None:
            return None
        return d
    except RowError:
        st.problem(sheet, row, f'{label} "{v}" isn\'t a valid date (use MM/DD/YYYY).')
        return None


def _parse_decimal(v) -> Decimal | None:
    if v is None or str(v).strip() == "":
        return None
    if isinstance(v, bool):
        return None
    s = str(v).strip().replace(",", "")
    try:
        return Decimal(s)
    except InvalidOperation:
        return None


def _fmt_val(v) -> str:
    if v is None or v == "":
        return "—"
    if isinstance(v, date):
        return v.strftime("%m/%d/%Y")
    if isinstance(v, Decimal):
        if v == v.to_integral_value():
            return str(int(v))
        return format(v.normalize(), "f")
    if isinstance(v, list):
        return ", ".join(str(x) for x in v) if v else "—"
    return str(v)


def _fmt_pay(basis: str, percent: Decimal | None, rate_cents: Decimal | None) -> str:
    if basis == "percent":
        return f"{_fmt_val(percent)}%"
    if basis == "per_mile":
        c = Decimal(str(rate_cents or 0))
        return f"${(c / 100):.2f}/mi"
    c = Decimal(str(rate_cents or 0))
    return f"${(c / 100):,.2f}/load"


def _same_decimal(a, b) -> bool:
    if a is None and b is None:
        return True
    if a is None or b is None:
        return False
    return Decimal(str(a)) == Decimal(str(b))


def _same_pay(b1, p1, r1, b2, p2, r2) -> bool:
    if b1 != b2:
        return False
    if b1 == "percent":
        return _same_decimal(p1, p2)
    return _same_decimal(r1, r2)


def _norm_choice(v: str | None) -> str:
    return re.sub(r"[^a-z]+", " ", (v or "").lower()).strip()


def _parse_ownership(v: str | None) -> str | None:
    c = _norm_choice(v)
    if c == "company":
        return "company"
    if c in ("owner operator", "owner op", "ownerop", "owner"):
        return "owner_op"
    return None


def _parse_trailer_owned(v: str | None) -> str | None:
    o = _parse_ownership(v)
    if o:
        return o
    if _norm_choice(v) == "leased":
        return "leased"
    return None


def _parse_trailer_type(v: str | None) -> str | None:
    c = _norm_choice(v)
    if c == "reefer":
        return "reefer"
    if c in ("dry van", "dry", "van"):
        return "dry"
    if c == "other":
        return "other"
    return None


def _parse_driver_role(v: str | None) -> str | None:
    c = _norm_choice(v)
    if c in ("company driver", "driver"):
        return "driver"
    if c in ("owner operator", "owner op", "ownerop", "owner"):
        return "owner"
    return None


def _parse_solo_team(v: str | None) -> str | None:
    c = _norm_choice(v)
    if c in ("solo", "team"):
        return c
    return None


def _parse_how_paid(v: str | None) -> str | None:
    c = _norm_choice(v)
    if c in ("percent of load", "percent", "pct"):
        return "percent"
    if c in ("per mile", "per loaded mile", "mile"):
        return "per_mile"
    if c in ("per load", "load", "flat"):
        return "per_load"
    return None


def _parse_last4_cell(v, sheet: str, row: int, label: str, st: _State) -> str | None:
    if v is None or str(v).strip() == "":
        return None
    try:
        return last4(v)
    except RowError:
        st.problem(sheet, row, f'{label} must be 4 letters or digits (got "{v}").')
        return None


def _friendly_pg_error(e: Exception) -> str:
    msg = str(e).split("\n")[0]
    code = getattr(e, "sqlstate", None)
    if code == "42501":
        return "Your role doesn't have permission for this change."
    if code == "23505":
        return f"Duplicate value in database ({msg})."
    if code == "23P01":
        return "Dates overlap an existing record in ABN."
    return msg


def run_fleet_list(conn: Connection, path: Path, mode: str = "preview") -> dict:
    """Validate and apply (or preview by rollback) the 3-sheet fleet Excel workbook."""
    if not path.exists():
        return {"error": "Uploaded file was not found."}
    size = path.stat().st_size
    if size == 0:
        return {"error": "The uploaded file is empty."}
    if size > MAX_FILE_BYTES:
        return {"error": "File is larger than 10 MB."}
    if path.suffix.lower() != ".xlsx":
        return {"error": "Only .xlsx Excel files are supported."}
    with path.open("rb") as fh:
        magic = fh.read(4)
    if not magic.startswith(b"PK"):
        return {"error": "This file isn't a valid .xlsx Excel workbook."}

    perm = conn.execute(
        """select app.can('fleet.create', 'fleet.edit') as fleet_ok,
                  app.can('drivers.create', 'drivers.edit') as drivers_ok,
                  app.can('settlements.edit') as pay_ok,
                  app.can('fleet.view') as fleet_view,
                  app.can('drivers.view') as drivers_view,
                  app.can('settlements.view', 'drivers.view') as pay_view"""
    ).fetchone()
    if not (perm["fleet_ok"] and perm["drivers_ok"] and perm["pay_ok"]):
        missing_parts = []
        if not perm["fleet_ok"]:
            missing_parts.append("fleet create/edit")
        if not perm["drivers_ok"]:
            missing_parts.append("drivers create/edit")
        if not perm["pay_ok"]:
            missing_parts.append("pay overrides edit")
        return {"error": f"Your role doesn't have permission to load the fleet list (needs {', '.join(missing_parts)})."}
    if not (perm["fleet_view"] and perm["drivers_view"] and perm["pay_view"]):
        return {"error": "Your role needs view access for fleet, drivers, and settlements to match existing records."}

    from openpyxl import load_workbook

    try:
        wb = load_workbook(path, read_only=True, data_only=True)
    except Exception:
        return {"error": "This file isn't a valid .xlsx Excel workbook."}

    st = _State()
    today = datetime.now(CENTRAL).date()

    try:
        if len(wb.worksheets) > MAX_SHEETS:
            return {"error": f"Workbook has too many sheets (max {MAX_SHEETS})."}
        by_title = {ws.title.strip().lower(): ws for ws in wb.worksheets}
        sheets_raw: dict[str, list[list]] = {}
        for req_name in ("Trucks", "Drivers", "Trailers"):
            ws = by_title.get(req_name.lower())
            if ws is None:
                st.problem("Workbook", 1, f'missing sheet "{req_name}". Download the empty sheet to get all three tabs.')
                continue
            ws.reset_dimensions()
            rows = []
            for idx, r in enumerate(ws.iter_rows(max_row=MAX_ROWS_PER_SHEET + 1, max_col=MAX_COLS_PER_SHEET, values_only=True)):
                if idx >= MAX_ROWS_PER_SHEET:
                    st.problem(req_name, MAX_ROWS_PER_SHEET + 1, f"more than {MAX_ROWS_PER_SHEET} rows is not supported.")
                    break
                rows.append(list(r))
            sheets_raw[req_name] = rows
    finally:
        wb.close()

    if len(sheets_raw) < 3:
        return {
            "mode": mode,
            "problems": [p.as_dict() for p in st.problems],
            "warnings": [],
            "trucks": [],
            "cards": [],
            "drivers": [],
            "trailers": [],
            "summary": {"trucks": 0, "cards": 0, "drivers": 0, "trailers": 0, "problems": len(st.problems)},
            **({"error": "Fix all problems before confirming. Nothing was saved.", "rolled_back": True} if mode == "commit" else {}),
        }

    # Check row 1 headers on all 3 sheets
    def map_and_check_headers(sheet_name: str, aliases: dict[str, list[str]], required: list[str], labels: dict[str, str]):
        rows = sheets_raw[sheet_name]
        if not rows:
            st.problem(sheet_name, 1, "header row is missing.")
            return {}
        cols = _map_row1(rows[0], aliases)
        for req in required:
            if cols.get(req) is None:
                st.problem(sheet_name, 1, f'missing required column "{labels[req]}".')
        return cols

    t_cols = map_and_check_headers("Trucks", TRUCK_ALIASES, TRUCK_REQUIRED, TRUCK_LABELS)
    d_cols = map_and_check_headers("Drivers", DRIVER_ALIASES, DRIVER_REQUIRED, DRIVER_LABELS)
    tr_cols = map_and_check_headers("Trailers", TRAILER_ALIASES, TRAILER_REQUIRED, TRAILER_LABELS)

    def non_empty_rows(rows: list[list]):
        for r_num, row in enumerate(rows[1:], start=2):
            if not row or all(c is None or str(c).strip() == "" for c in row):
                continue
            yield r_num, row

    # Load lookup tables under RLS
    entities = conn.execute("select id, name, short_name, active from entities").fetchall()
    entity_lookup: dict[str, dict] = {}
    for e in entities:
        entity_lookup[e["short_name"].strip().lower()] = e
        entity_lookup[e["name"].strip().lower()] = e

    def resolve_company(val: str | None, sheet: str, row: int) -> dict | None:
        if not val:
            return None
        e = entity_lookup.get(val.strip().lower())
        if not e:
            st.problem(sheet, row, f'company "{val}" isn\'t in ABN yet (add it in Admin → Companies).')
            return None
        if not e["active"]:
            st.problem(sheet, row, f'company "{val}" is archived in ABN.')
            return None
        return e

    existing_trucks_rows = conn.execute("select * from trucks").fetchall()
    trucks_by_unit = {r["unit_no"].strip().lower(): r for r in existing_trucks_rows}
    trucks_by_id = {r["id"]: r for r in existing_trucks_rows}
    trucks_by_eld = {r["eld_device_id"].strip().lower(): r for r in existing_trucks_rows if r["eld_device_id"]}
    trucks_by_toll = {r["toll_transponder"].strip().lower(): r for r in existing_trucks_rows if r["toll_transponder"]}
    entities_by_id = {e["id"]: e for e in entities}

    existing_cards_rows = conn.execute("select * from fuel_cards order by id").fetchall()
    active_cards = {(r["provider"], r["last4"].upper()): r for r in existing_cards_rows if r["status"] == "active" and r["end_date"] is None}

    existing_people_rows = conn.execute("select * from people order by id").fetchall()
    people_by_id = {r["id"]: r for r in existing_people_rows}

    existing_asg_rows = conn.execute("select * from truck_assignments where end_date is null order by id").fetchall()
    asg_by_person = {r["person_id"]: r for r in existing_asg_rows}

    existing_ov_rows = conn.execute("select * from person_pay_overrides where end_date is null order by start_date desc, id desc").fetchall()
    ov_by_person: dict[int, dict] = {}
    for r in existing_ov_rows:
        ov_by_person.setdefault(r["person_id"], r)

    pay_tiers = conn.execute("select * from pay_tiers where active order by id").fetchall()
    tiers_by_id = {r["id"]: r for r in conn.execute("select * from pay_tiers").fetchall()}

    existing_trailers = {r["number"].strip().lower(): r for r in conn.execute("select * from trailers").fetchall()}

    # ── Parse Trucks ──
    parsed_trucks: list[dict] = []
    seen_truck_units: dict[str, int] = {}
    seen_eld: dict[str, tuple[int, str]] = {}
    seen_toll: dict[str, tuple[int, str]] = {}
    seen_cards: dict[tuple[str, str], tuple[int, str]] = {}

    if all(t_cols.get(k) is not None for k in TRUCK_REQUIRED):
        for r_num, row in non_empty_rows(sheets_raw["Trucks"]):
            before_probs = len(st.problems)
            unit_no = _unit_str(_cell(row, t_cols, "unit_no"))
            if not unit_no:
                st.problem("Trucks", r_num, "Truck number is required.")
            company_raw = _str(_cell(row, t_cols, "company"))
            if not company_raw:
                st.problem("Trucks", r_num, "Company is required.")
            ent = resolve_company(company_raw, "Trucks", r_num) if company_raw else None

            owned_raw = _str(_cell(row, t_cols, "ownership"))
            ownership = _parse_ownership(owned_raw) if owned_raw else None
            if not owned_raw:
                st.problem("Trucks", r_num, "Owned by is required (Company or Owner-operator).")
            elif not ownership:
                st.problem("Trucks", r_num, f'Owned by must be Company or Owner-operator, not "{owned_raw}".')

            tank_raw = _cell(row, t_cols, "tank_capacity_gal")
            tank_gal: Decimal | None = None
            if tank_raw is None or str(tank_raw).strip() == "":
                st.problem("Trucks", r_num, "Tank size, both tanks (gal) is required.")
            else:
                tank_gal = _parse_decimal(tank_raw)
                if tank_gal is None or tank_gal <= 0 or tank_gal > Decimal("99999.99"):
                    st.problem("Trucks", r_num, f'Tank size must be a positive number (got "{tank_raw}").')
                else:
                    tank_gal = tank_gal.quantize(Decimal("0.01"))

            in_svc_raw = _cell(row, t_cols, "in_service_date")
            if in_svc_raw is None or str(in_svc_raw).strip() == "":
                st.problem("Trucks", r_num, "In service since is required.")
                in_svc = None
            else:
                in_svc = _parse_date_cell(in_svc_raw, "Trucks", r_num, "In service since", st)

            vin = _str(_cell(row, t_cols, "vin"))
            if vin:
                vin = vin.upper()
            year_raw = _cell(row, t_cols, "year")
            year_val: int | None = None
            if year_raw is not None and str(year_raw).strip() != "":
                yd = _parse_decimal(year_raw)
                if yd is None or yd != yd.to_integral_value() or not (1950 <= int(yd) <= 2100):
                    st.problem("Trucks", r_num, f'Year must be a 4-digit year (got "{year_raw}").')
                else:
                    year_val = int(yd)

            make = _str(_cell(row, t_cols, "make"))
            model = _str(_cell(row, t_cols, "model"))
            plate = _str(_cell(row, t_cols, "plate"))
            plate_state = _str(_cell(row, t_cols, "plate_state"))
            if plate_state:
                plate_state = plate_state.upper()

            reg_exp = _parse_date_cell(_cell(row, t_cols, "registration_expires"), "Trucks", r_num, "Registration expires", st)
            ins_exp = _parse_date_cell(_cell(row, t_cols, "insurance_expires"), "Trucks", r_num, "Insurance expires", st)
            insp_exp = _parse_date_cell(_cell(row, t_cols, "inspection_expires"), "Trucks", r_num, "Yearly inspection due", st)

            eld_id = _str(_cell(row, t_cols, "eld_device_id"))
            toll_tag = _str(_cell(row, t_cols, "toll_transponder"))
            tcs_last4 = _parse_last4_cell(_cell(row, t_cols, "tcs_last4"), "Trucks", r_num, "TCS card, last 4", st)
            mudflap_last4 = _parse_last4_cell(_cell(row, t_cols, "mudflap_last4"), "Trucks", r_num, "Mudflap card, last 4", st)
            notes = _str(_cell(row, t_cols, "notes"))

            if unit_no:
                uk = unit_no.lower()
                if uk in seen_truck_units:
                    st.problem("Trucks", r_num, f"truck {unit_no} is listed twice (first on row {seen_truck_units[uk]}).")
                else:
                    seen_truck_units[uk] = r_num

                existing_t = trucks_by_unit.get(uk)
                if existing_t and in_svc and existing_t["out_of_service_date"] and in_svc > existing_t["out_of_service_date"]:
                    st.problem("Trucks", r_num, f"In service since ({in_svc:%m/%d/%Y}) is after out-of-service date ({existing_t['out_of_service_date']:%m/%d/%Y}).")

                if eld_id:
                    ek = eld_id.lower()
                    if ek in seen_eld:
                        st.problem("Trucks", r_num, f'Panda ELD device ID "{eld_id}" is already listed on truck {seen_eld[ek][1]} (row {seen_eld[ek][0]}).')
                    else:
                        seen_eld[ek] = (r_num, unit_no)
                    other = trucks_by_eld.get(ek)
                    if other and (not existing_t or other["id"] != existing_t["id"]):
                        st.problem("Trucks", r_num, f'Panda ELD device ID "{eld_id}" is already used on truck {other["unit_no"]}.')

                if toll_tag:
                    tk = toll_tag.lower()
                    if tk in seen_toll:
                        st.problem("Trucks", r_num, f'Toll tag number "{toll_tag}" is already listed on truck {seen_toll[tk][1]} (row {seen_toll[tk][0]}).')
                    else:
                        seen_toll[tk] = (r_num, unit_no)
                    other = trucks_by_toll.get(tk)
                    if other and (not existing_t or other["id"] != existing_t["id"]):
                        st.problem("Trucks", r_num, f'Toll tag number "{toll_tag}" is already used on truck {other["unit_no"]}.')

                for prov, l4 in (("TCS", tcs_last4), ("Mudflap", mudflap_last4)):
                    if l4:
                        ck = (prov, l4.upper())
                        if ck in seen_cards:
                            st.problem("Trucks", r_num, f"{prov} card {l4} is already listed on truck {seen_cards[ck][1]} (row {seen_cards[ck][0]}).")
                        else:
                            seen_cards[ck] = (r_num, unit_no)

                for exp_label, exp_d in (("registration", reg_exp), ("insurance", ins_exp), ("yearly inspection", insp_exp)):
                    if exp_d and exp_d < today:
                        st.warnings.append(f"Trucks, row {r_num}: truck {unit_no} {exp_label} expired {exp_d:%m/%d/%Y}.")

            parsed_trucks.append({
                "row": r_num,
                "valid": len(st.problems) == before_probs,
                "unit_no": unit_no,
                "entity": ent,
                "ownership": ownership,
                "tank_capacity_gal": tank_gal,
                "in_service_date": in_svc,
                "vin": vin,
                "year": year_val,
                "make": make,
                "model": model,
                "plate": plate,
                "plate_state": plate_state,
                "registration_expires": reg_exp,
                "insurance_expires": ins_exp,
                "inspection_expires": insp_exp,
                "eld_device_id": eld_id,
                "toll_transponder": toll_tag,
                "tcs_last4": tcs_last4,
                "mudflap_last4": mudflap_last4,
                "notes": notes,
            })

    known_truck_units = set(trucks_by_unit.keys()) | {t["unit_no"].lower() for t in parsed_trucks if t["unit_no"]}

    # Helper to match person in same company by full_name or alias
    def match_person_in_company(full_name: str, alias_list: list[str], entity_id: int, row_num: int) -> dict | None:
        keys = {full_name.strip().lower()} | {a.strip().lower() for a in alias_list if a.strip()}
        matches = []
        for p in existing_people_rows:
            if p["entity_id"] != entity_id:
                continue
            p_keys = {p["full_name"].strip().lower()} | {a.strip().lower() for a in (p["aliases"] or []) if a.strip()}
            if keys & p_keys:
                matches.append(p)
        if len(matches) > 1:
            st.problem("Drivers", row_num, f'"{full_name}" matches more than one person in {entities_by_id[entity_id]["short_name"]}.')
            return None
        return matches[0] if matches else None

    def match_pay_tier(role: str, solo_team: str, basis: str, percent: Decimal | None, rate_cents: Decimal | None) -> tuple[dict, bool]:
        want_none = solo_team == "solo"
        pool = [t for t in pay_tiers if t["role"] == role and ((t["team_model"] == "none") if want_none else (t["team_model"] != "none"))]
        if not pool:
            pool = [t for t in pay_tiers if t["role"] == role]
        pref_code = {
            ("driver", "solo"): "solo_std",
            ("driver", "team"): "team_std",
            ("owner", "solo"): "owner_std",
            ("owner", "team"): "owner_team",
        }[(role, solo_team)]
        exact = [t for t in pool if _same_pay(t["basis"], t["percent"], t["rate_cents"], basis, percent, rate_cents)]
        if exact:
            exact.sort(key=lambda t: (t["code"] != pref_code, t["id"]))
            return exact[0], False
        pool.sort(key=lambda t: (t["code"] != pref_code, t["id"]))
        return pool[0], True

    # ── Parse Drivers ──
    parsed_drivers: list[dict] = []
    seen_driver_keys: dict[tuple[int, str], int] = {}

    if all(d_cols.get(k) is not None for k in DRIVER_REQUIRED):
        for r_num, row in non_empty_rows(sheets_raw["Drivers"]):
            before_probs = len(st.problems)
            full_name = _str(_cell(row, d_cols, "full_name"))
            if not full_name:
                st.problem("Drivers", r_num, "Full name is required.")

            company_raw = _str(_cell(row, d_cols, "company"))
            if not company_raw:
                st.problem("Drivers", r_num, "Company is required.")
            ent = resolve_company(company_raw, "Drivers", r_num) if company_raw else None

            role_raw = _str(_cell(row, d_cols, "role"))
            role = _parse_driver_role(role_raw) if role_raw else None
            if not role_raw:
                st.problem("Drivers", r_num, "Type is required (Company driver or Owner-operator).")
            elif not role:
                st.problem("Drivers", r_num, f'Type must be Company driver or Owner-operator, not "{role_raw}".')

            truck_no = _unit_str(_cell(row, d_cols, "truck_no"))
            if not truck_no:
                st.problem("Drivers", r_num, "Truck number now is required.")
            elif truck_no.lower() not in known_truck_units:
                st.problem("Drivers", r_num, f"truck {truck_no} isn't in the Trucks sheet or in ABN.")

            st_raw = _str(_cell(row, d_cols, "solo_team"))
            solo_team = _parse_solo_team(st_raw) if st_raw else None
            if not st_raw:
                st.problem("Drivers", r_num, "Solo or team is required (Solo or Team).")
            elif not solo_team:
                st.problem("Drivers", r_num, f'Solo or team must be Solo or Team, not "{st_raw}".')

            truck_since_raw = _cell(row, d_cols, "truck_since")
            if truck_since_raw is None or str(truck_since_raw).strip() == "":
                st.problem("Drivers", r_num, "On this truck since is required.")
                truck_since = None
            else:
                truck_since = _parse_date_cell(truck_since_raw, "Drivers", r_num, "On this truck since", st)

            how_raw = _str(_cell(row, d_cols, "how_paid"))
            basis = _parse_how_paid(how_raw) if how_raw else None
            if not how_raw:
                st.problem("Drivers", r_num, "How paid is required (Percent of load, Per mile, or Per load).")
            elif not basis:
                st.problem("Drivers", r_num, f'How paid must be Percent of load, Per mile, or Per load, not "{how_raw}".')

            pay_raw = _cell(row, d_cols, "pay_amount")
            percent: Decimal | None = None
            rate_cents: Decimal | None = None
            if pay_raw is None or str(pay_raw).strip() == "":
                st.problem("Drivers", r_num, "Pay amount is required.")
            elif basis:
                s_pay = str(pay_raw).strip().replace(",", "")
                if basis == "percent":
                    if s_pay.startswith("$"):
                        st.problem("Drivers", r_num, f'Pay amount "{pay_raw}" has a dollar sign, but How paid is Percent of load.')
                    else:
                        s_pay = s_pay.rstrip("%").strip()
                        val = _parse_decimal(s_pay)
                        if val is None:
                            st.problem("Drivers", r_num, f'Pay amount "{pay_raw}" must be a number (e.g. 30 for 30%).')
                        elif val <= 0:
                            st.problem("Drivers", r_num, "Pay amount must be greater than 0.")
                        elif val < 1:
                            pct_guess = _fmt_val((val * 100).quantize(Decimal("0.01")))
                            st.problem("Drivers", r_num, f"pay amount {_fmt_val(val)} looks like a decimal for {pct_guess}%. Enter {pct_guess} for {pct_guess}% (not {_fmt_val(val)}).")
                        elif val > 100:
                            st.problem("Drivers", r_num, f"percent pay cannot be over 100 (got {_fmt_val(val)}).")
                        else:
                            percent = val.quantize(Decimal("0.01"))
                else:
                    s_pay = s_pay.lstrip("$").strip()
                    val = _parse_decimal(s_pay)
                    if val is None:
                        st.problem("Drivers", r_num, f'Pay amount "{pay_raw}" must be a dollar amount.')
                    elif val <= 0:
                        st.problem("Drivers", r_num, "Pay amount must be greater than 0.")
                    else:
                        rc = (val * 100).quantize(Decimal("0.01"))
                        if basis == "per_mile" and rc > 2000:
                            st.problem("Drivers", r_num, f"per-mile pay ${_fmt_val(val)}/mi looks too high — enter dollars per mile like 0.65 for 65 cents.")
                        else:
                            rate_cents = rc

            hire_raw = _cell(row, d_cols, "hire_date")
            if hire_raw is None or str(hire_raw).strip() == "":
                st.problem("Drivers", r_num, "Hire date is required.")
                hire_date = None
            else:
                hire_date = _parse_date_cell(hire_raw, "Drivers", r_num, "Hire date", st)

            aliases_raw = _str(_cell(row, d_cols, "aliases"))
            alias_list = [a.strip() for a in (aliases_raw or "").split(",") if a.strip()]
            phone = _str(_cell(row, d_cols, "phone"))
            cdl_state = _str(_cell(row, d_cols, "license_state"))
            if cdl_state:
                cdl_state = cdl_state.upper()
            cdl_exp = _parse_date_cell(_cell(row, d_cols, "license_expires"), "Drivers", r_num, "CDL expires", st)
            med_exp = _parse_date_cell(_cell(row, d_cols, "medical_card_expires"), "Drivers", r_num, "Medical card expires", st)
            notes = _str(_cell(row, d_cols, "notes"))

            existing_p = None
            if full_name and ent:
                all_names = [full_name] + alias_list
                dup_row = None
                for nm in all_names:
                    k = (ent["id"], nm.lower())
                    if k in seen_driver_keys:
                        dup_row = seen_driver_keys[k]
                        break
                if dup_row is not None:
                    st.problem("Drivers", r_num, f'"{full_name}" is listed twice in the Drivers sheet (first on row {dup_row}).')
                else:
                    for nm in all_names:
                        seen_driver_keys[(ent["id"], nm.lower())] = r_num
                    existing_p = match_person_in_company(full_name, alias_list, ent["id"], r_num)
                    if existing_p and hire_date and existing_p["end_date"] and hire_date > existing_p["end_date"]:
                        st.problem("Drivers", r_num, f"Hire date ({hire_date:%m/%d/%Y}) is after {full_name}'s end date ({existing_p['end_date']:%m/%d/%Y}).")

            if full_name:
                for exp_label, exp_d in (("CDL", cdl_exp), ("medical card", med_exp)):
                    if exp_d and exp_d < today:
                        st.warnings.append(f"Drivers, row {r_num}: {full_name} {exp_label} expired {exp_d:%m/%d/%Y}.")

            tier, needs_override = (None, False)
            if role and solo_team and basis and (percent is not None or rate_cents is not None):
                if not pay_tiers:
                    st.problem("Drivers", r_num, "No active pay tiers found in ABN.")
                else:
                    tier, needs_override = match_pay_tier(role, solo_team, basis, percent, rate_cents)

            parsed_drivers.append({
                "row": r_num,
                "valid": len(st.problems) == before_probs,
                "full_name": full_name,
                "entity": ent,
                "role": role,
                "truck_no": truck_no,
                "solo_team": solo_team,
                "truck_since": truck_since,
                "basis": basis,
                "percent": percent,
                "rate_cents": rate_cents,
                "hire_date": hire_date,
                "aliases_in": alias_list,
                "aliases_cell_present": aliases_raw is not None,
                "phone": phone,
                "license_state": cdl_state,
                "license_expires": cdl_exp,
                "medical_card_expires": med_exp,
                "notes": notes,
                "existing_person": existing_p,
                "tier": tier,
                "needs_override": needs_override,
            })

    # Check truck capacity across sheet rows AND remaining DB assignments
    sheet_person_ids = {d["existing_person"]["id"] for d in parsed_drivers if d["existing_person"]}
    drivers_by_truck: dict[str, list[dict]] = {}
    for d in parsed_drivers:
        if d["truck_no"] and d["solo_team"]:
            drivers_by_truck.setdefault(d["truck_no"].lower(), []).append(d)

    for uk, dlist in drivers_by_truck.items():
        solo_rows = [d for d in dlist if d["solo_team"] == "solo"]
        team_rows = [d for d in dlist if d["solo_team"] == "team"]
        t_unit = dlist[0]["truck_no"]

        if solo_rows and team_rows:
            first_solo = solo_rows[0]
            for tm in team_rows:
                st.problem("Drivers", tm["row"], f'truck {t_unit} cannot have both a Solo driver ({first_solo["full_name"] or f"row {first_solo['row']}"}) and a Team driver.')
        elif len(solo_rows) > 1:
            first = solo_rows[0]
            for extra in solo_rows[1:]:
                st.problem("Drivers", extra["row"], f'truck {t_unit} already has a Solo driver ({first["full_name"] or f"row {first['row']}"} on row {first["row"]}).')
        elif len(team_rows) > 2:
            n1 = team_rows[0]["full_name"] or f"row {team_rows[0]['row']}"
            n2 = team_rows[1]["full_name"] or f"row {team_rows[1]['row']}"
            for extra in team_rows[2:]:
                st.problem("Drivers", extra["row"], f"truck {t_unit} already has two Team drivers ({n1} and {n2}).")

        # Also check remaining active DB assignments on that truck (drivers not in the sheet)
        existing_t = trucks_by_unit.get(uk)
        if existing_t:
            remaining_db = [
                a for a in existing_asg_rows
                if a["truck_id"] == existing_t["id"] and a["person_id"] not in sheet_person_ids
            ]
            if remaining_db:
                rem_solo = [a for a in remaining_db if a["seat"] == "solo"]
                rem_team = [a for a in remaining_db if a["seat"] != "solo"]
                for d in dlist:
                    if d["solo_team"] == "solo":
                        other = people_by_id[remaining_db[0]["person_id"]]["full_name"]
                        st.problem("Drivers", d["row"], f"truck {t_unit} already has an active driver in ABN ({other}). End that assignment in Admin → Assignments first or include them in this sheet.")
                    elif d["solo_team"] == "team" and rem_solo:
                        other = people_by_id[rem_solo[0]["person_id"]]["full_name"]
                        st.problem("Drivers", d["row"], f"truck {t_unit} already has active Solo driver {other} in ABN.")
                if not rem_solo and len(rem_team) + len(team_rows) > 2:
                    names = [people_by_id[a["person_id"]]["full_name"] for a in rem_team]
                    for d in team_rows:
                        st.problem("Drivers", d["row"], f"truck {t_unit} already has active team driver(s) in ABN ({', '.join(names)}).")

    # ── Parse Trailers ──
    parsed_trailers: list[dict] = []
    seen_trailers: dict[str, int] = {}

    if all(tr_cols.get(k) is not None for k in TRAILER_REQUIRED):
        for r_num, row in non_empty_rows(sheets_raw["Trailers"]):
            before_probs = len(st.problems)
            num = _unit_str(_cell(row, tr_cols, "number"))
            if not num:
                st.problem("Trailers", r_num, "Trailer number is required.")
            else:
                nk = num.lower()
                if nk in seen_trailers:
                    st.problem("Trailers", r_num, f"trailer {num} is listed twice (first on row {seen_trailers[nk]}).")
                else:
                    seen_trailers[nk] = r_num

            type_raw = _str(_cell(row, tr_cols, "type"))
            t_type = _parse_trailer_type(type_raw) if type_raw else None
            if not type_raw:
                st.problem("Trailers", r_num, "Type is required (Reefer, Dry van, or Other).")
            elif not t_type:
                st.problem("Trailers", r_num, f'Type must be Reefer, Dry van, or Other, not "{type_raw}".')

            owned_raw = _str(_cell(row, tr_cols, "owned_by"))
            owned_by = _parse_trailer_owned(owned_raw) if owned_raw else None
            if not owned_raw:
                st.problem("Trailers", r_num, "Owned by is required (Company, Owner-operator, or Leased).")
            elif not owned_by:
                st.problem("Trailers", r_num, f'Owned by must be Company, Owner-operator, or Leased, not "{owned_raw}".')

            truck_no = _unit_str(_cell(row, tr_cols, "truck_no"))
            if truck_no and truck_no.lower() not in known_truck_units:
                st.problem("Trailers", r_num, f"truck {truck_no} isn't in the Trucks sheet or in ABN.")

            plate = _str(_cell(row, tr_cols, "license_plate"))
            reg_exp = _parse_date_cell(_cell(row, tr_cols, "registration_expires"), "Trailers", r_num, "Registration expires", st)
            insp_exp = _parse_date_cell(_cell(row, tr_cols, "inspection_expires"), "Trailers", r_num, "Yearly inspection expires", st)

            if num:
                for exp_label, exp_d in (("registration", reg_exp), ("yearly inspection", insp_exp)):
                    if exp_d and exp_d < today:
                        st.warnings.append(f"Trailers, row {r_num}: trailer {num} {exp_label} expired {exp_d:%m/%d/%Y}.")

            parsed_trailers.append({
                "row": r_num,
                "valid": len(st.problems) == before_probs,
                "number": num,
                "type": t_type,
                "owned_by": owned_by,
                "truck_no": truck_no,
                "license_plate": plate,
                "registration_expires": reg_exp,
                "inspection_expires": insp_exp,
            })

    # ── Execute inside a SAVEPOINT so preview is real SQL rolled back & commit is all-or-nothing ──
    conn.execute("savepoint fleet_list_tx")

    preview_trucks: list[dict] = []
    preview_cards: list[dict] = []
    preview_drivers: list[dict] = []
    preview_trailers: list[dict] = []

    def exec_sp(sheet: str, row_num: int, fn):
        conn.execute("savepoint fleet_row")
        try:
            res = fn()
            conn.execute("release savepoint fleet_row")
            return res
        except pg_errors.Error as e:
            conn.execute("rollback to savepoint fleet_row")
            conn.execute("release savepoint fleet_row")
            st.problem(sheet, row_num, _friendly_pg_error(e))
            return None

    # 1) Apply Trucks & Fuel Cards
    truck_id_by_unit: dict[str, int] = {k: r["id"] for k, r in trucks_by_unit.items()}
    for t in parsed_trucks:
        if not t["valid"]:
            preview_trucks.append({
                "row": t["row"], "unit_no": t["unit_no"] or "—",
                "company": t["entity"]["short_name"] if t["entity"] else "—",
                "status": "error", "changes": [],
            })
            continue
        uk = t["unit_no"].lower()
        cur = trucks_by_unit.get(uk)
        if cur is None:
            def ins_truck(t=t):
                r = conn.execute(
                    """insert into trucks (unit_no, entity_id, ownership, tank_capacity_gal, in_service_date,
                                           vin, year, make, model, plate, plate_state,
                                           registration_expires, insurance_expires, inspection_expires,
                                           eld_device_id, toll_transponder, notes)
                       values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
                    (t["unit_no"], t["entity"]["id"], t["ownership"], t["tank_capacity_gal"], t["in_service_date"],
                     t["vin"], t["year"], t["make"], t["model"], t["plate"], t["plate_state"],
                     t["registration_expires"], t["insurance_expires"], t["inspection_expires"],
                     t["eld_device_id"], t["toll_transponder"], t["notes"]),
                ).fetchone()
                return r["id"]
            new_id = exec_sp("Trucks", t["row"], ins_truck)
            if new_id is not None:
                truck_id_by_unit[uk] = new_id
                preview_trucks.append({
                    "row": t["row"], "unit_no": t["unit_no"], "company": t["entity"]["short_name"],
                    "status": "new", "changes": [],
                })
        else:
            changes: list[str] = []
            updates: dict[str, object] = {}

            def chk_truck(col: str, label: str, new_v, is_dec: bool = False):
                if new_v is None:
                    return
                old_v = cur[col]
                same = _same_decimal(old_v, new_v) if is_dec else (old_v == new_v)
                if not same:
                    if col == "entity_id":
                        changes.append(f"{label}: {entities_by_id[old_v]['short_name']} → {entities_by_id[new_v]['short_name']}")
                    else:
                        changes.append(f"{label}: {_fmt_val(old_v)} → {_fmt_val(new_v)}")
                    updates[col] = new_v

            chk_truck("entity_id", "company", t["entity"]["id"])
            chk_truck("ownership", "owned by", t["ownership"])
            chk_truck("tank_capacity_gal", "tank size", t["tank_capacity_gal"], is_dec=True)
            chk_truck("in_service_date", "in service", t["in_service_date"])
            chk_truck("vin", "VIN", t["vin"])
            chk_truck("year", "year", t["year"])
            chk_truck("make", "make", t["make"])
            chk_truck("model", "model", t["model"])
            chk_truck("plate", "plate", t["plate"])
            chk_truck("plate_state", "plate state", t["plate_state"])
            chk_truck("registration_expires", "registration expires", t["registration_expires"])
            chk_truck("insurance_expires", "insurance expires", t["insurance_expires"])
            chk_truck("inspection_expires", "yearly inspection", t["inspection_expires"])
            chk_truck("eld_device_id", "ELD ID", t["eld_device_id"])
            chk_truck("toll_transponder", "toll tag", t["toll_transponder"])
            chk_truck("notes", "notes", t["notes"])

            if updates:
                def upd_truck(updates=updates, tid=cur["id"]):
                    sets = ", ".join(f"{k} = %s" for k in updates)
                    conn.execute(f"update trucks set {sets} where id = %s", [*updates.values(), tid])
                    return True
                ok = exec_sp("Trucks", t["row"], upd_truck)
                if ok:
                    preview_trucks.append({
                        "row": t["row"], "unit_no": cur["unit_no"], "company": t["entity"]["short_name"],
                        "status": "changed", "changes": changes,
                    })
            else:
                preview_trucks.append({
                    "row": t["row"], "unit_no": cur["unit_no"], "company": t["entity"]["short_name"],
                    "status": "same", "changes": [],
                })

        tid = truck_id_by_unit.get(uk)
        if tid is None:
            continue
        for prov, l4 in (("TCS", t["tcs_last4"]), ("Mudflap", t["mudflap_last4"])):
            if not l4:
                continue
            ck = (prov, l4.upper())
            cur_card = active_cards.get(ck)
            if cur_card is None:
                # Check if a closed/lost card overlaps t["in_service_date"]
                overlap = conn.execute(
                    """select id, start_date, end_date from fuel_cards
                        where provider = %s and last4 = %s
                          and daterange(start_date, end_date, '[]') && daterange(%s::date, null::date, '[]')
                        limit 1""",
                    (prov, l4, t["in_service_date"]),
                ).fetchone()
                if overlap:
                    st.problem("Trucks", t["row"], f"{prov} card {l4} overlaps an older card record ({overlap['start_date']:%m/%d/%Y}–{overlap['end_date']:%m/%d/%Y}).")
                    continue

                def ins_card(prov=prov, l4=l4, tid=tid, sd=t["in_service_date"]):
                    conn.execute(
                        "insert into fuel_cards (provider, last4, truck_id, start_date, status) values (%s,%s,%s,%s,'active')",
                        (prov, l4, tid, sd),
                    )
                    return True
                if exec_sp("Trucks", t["row"], ins_card):
                    preview_cards.append({
                        "row": t["row"], "provider": prov, "last4": l4, "truck": t["unit_no"],
                        "status": "new", "changes": [],
                    })
            elif cur_card["truck_id"] == tid:
                preview_cards.append({
                    "row": t["row"], "provider": prov, "last4": l4, "truck": t["unit_no"],
                    "status": "same", "changes": [],
                })
            elif cur_card["truck_id"] is None:
                def link_card(cid=cur_card["id"], tid=tid):
                    conn.execute("update fuel_cards set truck_id = %s where id = %s", (tid, cid))
                    return True
                if exec_sp("Trucks", t["row"], link_card):
                    preview_cards.append({
                        "row": t["row"], "provider": prov, "last4": l4, "truck": t["unit_no"],
                        "status": "changed", "changes": [f"truck: — → {t['unit_no']}"],
                    })
            else:
                old_unit = trucks_by_id[cur_card["truck_id"]]["unit_no"] if cur_card["truck_id"] in trucks_by_id else str(cur_card["truck_id"])
                eff = t["in_service_date"] if t["in_service_date"] > cur_card["start_date"] else today
                if eff <= cur_card["start_date"]:
                    st.problem("Trucks", t["row"], f"{prov} card {l4} is already active on truck {old_unit} since {cur_card['start_date']:%m/%d/%Y}.")
                    continue

                def move_card(cid=cur_card["id"], tid=tid, prov=prov, l4=l4, eff=eff):
                    conn.execute("update fuel_cards set end_date = %s, status = 'closed' where id = %s", (eff - timedelta(days=1), cid))
                    conn.execute("insert into fuel_cards (provider, last4, truck_id, start_date, status) values (%s,%s,%s,%s,'active')", (prov, l4, tid, eff))
                    return True
                if exec_sp("Trucks", t["row"], move_card):
                    preview_cards.append({
                        "row": t["row"], "provider": prov, "last4": l4, "truck": t["unit_no"],
                        "status": "changed", "changes": [f"truck: {old_unit} → {t['unit_no']}"],
                    })

    # 2) Upsert People & prepare Assignment + Pay plans
    driver_plans: list[dict] = []
    # Track allocated team seats per truck_id in two passes so existing team_a/team_b seats are preserved first
    allocated_seats: dict[int, dict[str, int]] = {}  # truck_id -> {seat: person_id}
    for tid in set(truck_id_by_unit.values()):
        rem = [a for a in existing_asg_rows if a["truck_id"] == tid and a["person_id"] not in sheet_person_ids]
        allocated_seats[tid] = {a["seat"]: a["person_id"] for a in rem}

    # Pass 1: reserve existing team_a / team_b seats for drivers staying on the same truck
    reserved_seat_by_row: dict[int, str] = {}
    for d in parsed_drivers:
        if not d["valid"] or d["solo_team"] != "team" or not d["existing_person"]:
            continue
        pid = d["existing_person"]["id"]
        tid = truck_id_by_unit.get(d["truck_no"].lower())
        cur_asg = asg_by_person.get(pid)
        if tid and cur_asg and cur_asg["truck_id"] == tid and cur_asg["seat"] in ("team_a", "team_b"):
            seats_taken = allocated_seats.setdefault(tid, {})
            if cur_asg["seat"] not in seats_taken:
                seats_taken[cur_asg["seat"]] = pid
                reserved_seat_by_row[d["row"]] = cur_asg["seat"]

    for d in parsed_drivers:
        if not d["valid"]:
            preview_drivers.append({
                "row": d["row"], "full_name": d["full_name"] or "—",
                "company": d["entity"]["short_name"] if d["entity"] else "—",
                "truck": d["truck_no"] or "—", "seat": d["solo_team"] or "—",
                "pay": "—", "status": "error", "changes": [],
            })
            continue

        cur_p = d["existing_person"]
        emp_type = "company_driver" if d["role"] == "driver" else "owner_operator"
        changes: list[str] = []
        person_id: int | None = None

        if cur_p is None:
            dedup_aliases: list[str] = []
            seen_al = {d["full_name"].lower()}
            for a in d["aliases_in"]:
                if a.lower() not in seen_al:
                    dedup_aliases.append(a)
                    seen_al.add(a.lower())

            def ins_person(d=d, dedup_aliases=dedup_aliases, emp_type=emp_type):
                r = conn.execute(
                    """insert into people (full_name, aliases, role, employment_type, entity_id, hire_date,
                                           phone, license_state, license_expires, medical_card_expires, notes)
                       values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
                    (d["full_name"], dedup_aliases, d["role"], emp_type, d["entity"]["id"], d["hire_date"],
                     d["phone"], d["license_state"], d["license_expires"], d["medical_card_expires"], d["notes"]),
                ).fetchone()
                return r["id"]
            person_id = exec_sp("Drivers", d["row"], ins_person)
            is_new_person = True
        else:
            is_new_person = False
            person_id = cur_p["id"]
            updates: dict[str, object] = {}

            def chk_person(col: str, label: str, new_v):
                if new_v is None:
                    return
                old_v = cur_p[col]
                if old_v != new_v:
                    changes.append(f"{label}: {_fmt_val(old_v)} → {_fmt_val(new_v)}")
                    updates[col] = new_v

            if cur_p["full_name"] != d["full_name"]:
                changes.append(f"name: {cur_p['full_name']} → {d['full_name']}")
                updates["full_name"] = d["full_name"]
            if cur_p["role"] != d["role"]:
                old_lbl = "Company driver" if cur_p["role"] == "driver" else "Owner-operator"
                new_lbl = "Company driver" if d["role"] == "driver" else "Owner-operator"
                changes.append(f"type: {old_lbl} → {new_lbl}")
                updates["role"] = d["role"]
                updates["employment_type"] = emp_type
            elif cur_p["employment_type"] != emp_type:
                updates["employment_type"] = emp_type

            # Merge aliases without blanking stored aliases
            if d["aliases_cell_present"] or (cur_p["full_name"] != d["full_name"]):
                old_aliases = list(cur_p["aliases"] or [])
                merged = list(old_aliases)
                seen_al = {x.strip().lower() for x in merged} | {d["full_name"].strip().lower()}
                if cur_p["full_name"].strip().lower() != d["full_name"].strip().lower() and cur_p["full_name"].strip().lower() not in seen_al:
                    merged.append(cur_p["full_name"])
                    seen_al.add(cur_p["full_name"].strip().lower())
                for a in d["aliases_in"]:
                    if a.strip().lower() not in seen_al:
                        merged.append(a.strip())
                        seen_al.add(a.strip().lower())
                if merged != old_aliases:
                    changes.append(f"other spellings: {_fmt_val(old_aliases)} → {_fmt_val(merged)}")
                    updates["aliases"] = merged

            chk_person("hire_date", "hire date", d["hire_date"])
            chk_person("phone", "phone", d["phone"])
            chk_person("license_state", "CDL state", d["license_state"])
            chk_person("license_expires", "CDL expires", d["license_expires"])
            chk_person("medical_card_expires", "medical card", d["medical_card_expires"])
            chk_person("notes", "notes", d["notes"])

            if updates:
                def upd_person(updates=updates, pid=person_id):
                    sets = ", ".join(f"{k} = %s" for k in updates)
                    conn.execute(f"update people set {sets} where id = %s", [*updates.values(), pid])
                    return True
                if not exec_sp("Drivers", d["row"], upd_person):
                    person_id = None

        if person_id is None:
            preview_drivers.append({
                "row": d["row"], "full_name": d["full_name"],
                "company": d["entity"]["short_name"], "truck": d["truck_no"],
                "seat": d["solo_team"], "pay": _fmt_pay(d["basis"], d["percent"], d["rate_cents"]),
                "status": "error", "changes": [],
            })
            continue

        tid = truck_id_by_unit.get(d["truck_no"].lower())
        if tid is None:
            preview_drivers.append({
                "row": d["row"], "full_name": d["full_name"],
                "company": d["entity"]["short_name"], "truck": d["truck_no"],
                "seat": d["solo_team"], "pay": _fmt_pay(d["basis"], d["percent"], d["rate_cents"]),
                "status": "error", "changes": [],
            })
            continue

        # Decide seat (pass 2: use reserved seat or first open team seat)
        cur_asg = asg_by_person.get(person_id)
        if d["solo_team"] == "solo":
            seat = "solo"
        elif d["row"] in reserved_seat_by_row:
            seat = reserved_seat_by_row[d["row"]]
        else:
            seats_taken = allocated_seats.setdefault(tid, {})
            if "team_a" not in seats_taken:
                seat = "team_a"
            elif "team_b" not in seats_taken:
                seat = "team_b"
            else:
                st.problem("Drivers", d["row"], f"truck {d['truck_no']} already has two Team seats filled.")
                preview_drivers.append({
                    "row": d["row"], "full_name": d["full_name"],
                    "company": d["entity"]["short_name"], "truck": d["truck_no"],
                    "seat": d["solo_team"], "pay": _fmt_pay(d["basis"], d["percent"], d["rate_cents"]),
                    "status": "error", "changes": [],
                })
                continue
            seats_taken[seat] = person_id

        # Check assignment change
        tier = d["tier"]
        asg_changed = False
        end_old_asg = None
        if cur_asg is None:
            asg_changed = True
        else:
            same_asg = (cur_asg["truck_id"] == tid and cur_asg["seat"] == seat and cur_asg["pay_tier_id"] == tier["id"])
            if not same_asg:
                if d["truck_since"] <= cur_asg["start_date"]:
                    st.problem("Drivers", d["row"], f"On this truck since ({d['truck_since']:%m/%d/%Y}) must be after {d['full_name']}'s current assignment start date ({cur_asg['start_date']:%m/%d/%Y}).")
                    continue
                asg_changed = True
                end_old_asg = (cur_asg["id"], d["truck_since"] - timedelta(days=1))
                if cur_asg["truck_id"] != tid:
                    old_u = trucks_by_id[cur_asg["truck_id"]]["unit_no"] if cur_asg["truck_id"] in trucks_by_id else str(cur_asg["truck_id"])
                    changes.append(f"truck: {old_u} → {d['truck_no']}")
                if cur_asg["seat"] != seat:
                    changes.append(f"seat: {cur_asg['seat']} → {seat}")

        # Check pay change
        cur_ov = ov_by_person.get(person_id)
        if cur_ov is not None:
            old_basis, old_pct, old_rc = cur_ov["basis"], cur_ov["percent"], cur_ov["rate_cents"]
        elif cur_asg is not None:
            old_t = tiers_by_id[cur_asg["pay_tier_id"]]
            old_basis, old_pct, old_rc = old_t["basis"], old_t["percent"], old_t["rate_cents"]
        else:
            old_basis, old_pct, old_rc = None, None, None

        pay_action = None  # None | ("create", start_date) | ("replace", old_ov_id_or_None, eff_date, needs_override)
        if old_basis is None:
            if d["needs_override"]:
                pay_action = ("create", d["truck_since"])
        elif not _same_pay(old_basis, old_pct, old_rc, d["basis"], d["percent"], d["rate_cents"]):
            min_after = cur_ov["start_date"] if cur_ov is not None else cur_asg["start_date"]
            if d["truck_since"] > min_after:
                eff_pay = d["truck_since"]
            elif today > min_after:
                eff_pay = today
            else:
                st.problem("Drivers", d["row"], f"On this truck since ({d['truck_since']:%m/%d/%Y}) must be after {d['full_name']}'s current pay start date ({min_after:%m/%d/%Y}).")
                continue
            changes.append(f"pay: {_fmt_pay(old_basis, old_pct, old_rc)} → {_fmt_pay(d['basis'], d['percent'], d['rate_cents'])}")
            pay_action = ("replace", cur_ov["id"] if cur_ov is not None else None, eff_pay, d["needs_override"])

        driver_plans.append({
            "d": d, "person_id": person_id, "tid": tid, "seat": seat, "tier": tier,
            "is_new_person": is_new_person, "changes": changes,
            "asg_changed": asg_changed, "end_old_asg": end_old_asg,
            "pay_action": pay_action,
        })

    # End old assignments & old overrides FIRST (allows swaps cleanly), then insert new ones
    failed_drivers: set[int] = set()
    for p in driver_plans:
        if p["end_old_asg"] is not None:
            aid, end_d = p["end_old_asg"]
            if not exec_sp("Drivers", p["d"]["row"], lambda aid=aid, end_d=end_d: conn.execute(
                "update truck_assignments set end_date = %s where id = %s", (end_d, aid)
            ) or True):
                failed_drivers.add(p["d"]["row"])
        pa = p["pay_action"]
        if pa and pa[0] == "replace" and pa[1] is not None:
            ov_id, eff_pay = pa[1], pa[2]
            if not exec_sp("Drivers", p["d"]["row"], lambda ov_id=ov_id, eff_pay=eff_pay: conn.execute(
                "update person_pay_overrides set end_date = %s where id = %s", (eff_pay - timedelta(days=1), ov_id)
            ) or True):
                failed_drivers.add(p["d"]["row"])

    for p in driver_plans:
        d = p["d"]
        if d["row"] in failed_drivers:
            continue
        if p["asg_changed"]:
            if not exec_sp("Drivers", d["row"], lambda p=p, d=d: conn.execute(
                """insert into truck_assignments (truck_id, person_id, seat, pay_tier_id, start_date)
                   values (%s,%s,%s,%s,%s)""",
                (p["tid"], p["person_id"], p["seat"], p["tier"]["id"], d["truck_since"]),
            ) or True):
                continue
        pa = p["pay_action"]
        if pa:
            if pa[0] == "create":
                start_d = pa[1]
                if not exec_sp("Drivers", d["row"], lambda p=p, d=d, start_d=start_d: conn.execute(
                    """insert into person_pay_overrides (person_id, basis, percent, rate_cents, start_date, reason)
                       values (%s,%s,%s,%s,%s,%s)""",
                    (p["person_id"], d["basis"], d["percent"], d["rate_cents"], start_d, OVERRIDE_REASON),
                ) or True):
                    continue
            elif pa[0] == "replace" and pa[3]:
                eff_pay = pa[2]
                if not exec_sp("Drivers", d["row"], lambda p=p, d=d, eff_pay=eff_pay: conn.execute(
                    """insert into person_pay_overrides (person_id, basis, percent, rate_cents, start_date, reason)
                       values (%s,%s,%s,%s,%s,%s)""",
                    (p["person_id"], d["basis"], d["percent"], d["rate_cents"], eff_pay, OVERRIDE_REASON),
                ) or True):
                    continue

        status = "new" if p["is_new_person"] else ("changed" if p["changes"] else "same")
        preview_drivers.append({
            "row": d["row"],
            "full_name": d["full_name"],
            "company": d["entity"]["short_name"],
            "truck": d["truck_no"],
            "seat": p["seat"],
            "pay": _fmt_pay(d["basis"], d["percent"], d["rate_cents"]),
            "status": status,
            "changes": p["changes"],
        })

    # Verify deferred truck_assignments_capacity trigger right now!
    if not st.problems:
        conn.execute("savepoint fleet_constraints")
        try:
            conn.execute("set constraints all immediate")
            conn.execute("release savepoint fleet_constraints")
        except pg_errors.Error as e:
            conn.execute("rollback to savepoint fleet_constraints")
            conn.execute("release savepoint fleet_constraints")
            st.problem("Drivers", 1, _friendly_pg_error(e))
        finally:
            conn.execute("set constraints all deferred")

    # 3) Apply Trailers
    for tr in parsed_trailers:
        if not tr["valid"]:
            preview_trailers.append({
                "row": tr["row"], "number": tr["number"] or "—",
                "type": tr["type"] or "—", "owned_by": tr["owned_by"] or "—",
                "truck": tr["truck_no"] or "—", "status": "error", "changes": [],
            })
            continue
        nk = tr["number"].lower()
        cur = existing_trailers.get(nk)
        tid = truck_id_by_unit.get(tr["truck_no"].lower()) if tr["truck_no"] else None

        if cur is None:
            def ins_trailer(tr=tr, tid=tid):
                conn.execute(
                    """insert into trailers (number, type, owned_by, truck_id, license_plate, registration_expires, inspection_expires)
                       values (%s,%s,%s,%s,%s,%s,%s)""",
                    (tr["number"], tr["type"], tr["owned_by"], tid, tr["license_plate"],
                     tr["registration_expires"], tr["inspection_expires"]),
                )
                return True
            if exec_sp("Trailers", tr["row"], ins_trailer):
                preview_trailers.append({
                    "row": tr["row"], "number": tr["number"], "type": tr["type"],
                    "owned_by": tr["owned_by"], "truck": tr["truck_no"] or "—",
                    "status": "new", "changes": [],
                })
        else:
            changes = []
            updates: dict[str, object] = {}

            def chk_tr(col: str, label: str, new_v):
                if new_v is None:
                    return
                old_v = cur[col]
                if old_v != new_v:
                    if col == "truck_id":
                        old_u = trucks_by_id[old_v]["unit_no"] if old_v in trucks_by_id else None
                        changes.append(f"{label}: {_fmt_val(old_u)} → {tr['truck_no']}")
                    else:
                        changes.append(f"{label}: {_fmt_val(old_v)} → {_fmt_val(new_v)}")
                    updates[col] = new_v

            chk_tr("type", "type", tr["type"])
            chk_tr("owned_by", "owned by", tr["owned_by"])
            chk_tr("truck_id", "usually on truck", tid)
            chk_tr("license_plate", "plate", tr["license_plate"])
            chk_tr("registration_expires", "registration expires", tr["registration_expires"])
            chk_tr("inspection_expires", "yearly inspection", tr["inspection_expires"])

            if updates:
                def upd_tr(updates=updates, trid=cur["id"]):
                    sets = ", ".join(f"{k} = %s" for k in updates)
                    conn.execute(f"update trailers set {sets} where id = %s", [*updates.values(), trid])
                    return True
                if exec_sp("Trailers", tr["row"], upd_tr):
                    cur_truck_u = tr["truck_no"] or (trucks_by_id[cur["truck_id"]]["unit_no"] if cur["truck_id"] in trucks_by_id else "—")
                    preview_trailers.append({
                        "row": tr["row"], "number": cur["number"], "type": tr["type"],
                        "owned_by": tr["owned_by"], "truck": cur_truck_u,
                        "status": "changed", "changes": changes,
                    })
            else:
                cur_truck_u = tr["truck_no"] or (trucks_by_id[cur["truck_id"]]["unit_no"] if cur["truck_id"] in trucks_by_id else "—")
                preview_trailers.append({
                    "row": tr["row"], "number": cur["number"], "type": tr["type"],
                    "owned_by": tr["owned_by"], "truck": cur_truck_u,
                    "status": "same", "changes": [],
                })

    total_rows = len(parsed_trucks) + len(parsed_drivers) + len(parsed_trailers)
    if total_rows == 0 and not st.problems:
        st.problem("Workbook", 1, "No rows found in Trucks, Drivers, or Trailers. Fill in the sheet and upload again.")

    summary = {
        "trucks": len(preview_trucks),
        "trucks_new": sum(1 for x in preview_trucks if x["status"] == "new"),
        "trucks_changed": sum(1 for x in preview_trucks if x["status"] == "changed"),
        "trucks_same": sum(1 for x in preview_trucks if x["status"] == "same"),
        "cards": len(preview_cards),
        "cards_new": sum(1 for x in preview_cards if x["status"] == "new"),
        "cards_changed": sum(1 for x in preview_cards if x["status"] == "changed"),
        "cards_same": sum(1 for x in preview_cards if x["status"] == "same"),
        "drivers": len(preview_drivers),
        "drivers_new": sum(1 for x in preview_drivers if x["status"] == "new"),
        "drivers_changed": sum(1 for x in preview_drivers if x["status"] == "changed"),
        "drivers_same": sum(1 for x in preview_drivers if x["status"] == "same"),
        "trailers": len(preview_trailers),
        "trailers_new": sum(1 for x in preview_trailers if x["status"] == "new"),
        "trailers_changed": sum(1 for x in preview_trailers if x["status"] == "changed"),
        "trailers_same": sum(1 for x in preview_trailers if x["status"] == "same"),
        "problems": len(st.problems),
        "warnings": len(st.warnings),
    }

    out = {
        "mode": mode,
        "problems": [p.as_dict() for p in st.problems],
        "warnings": st.warnings,
        "trucks": preview_trucks,
        "cards": preview_cards,
        "drivers": preview_drivers,
        "trailers": preview_trailers,
        "summary": summary,
    }

    if mode == "preview":
        conn.execute("rollback to savepoint fleet_list_tx")
        conn.execute("release savepoint fleet_list_tx")
        return out

    if st.problems:
        conn.execute("rollback to savepoint fleet_list_tx")
        conn.execute("release savepoint fleet_list_tx")
        out["error"] = "Fix all problems before confirming. Nothing was saved."
        out["rolled_back"] = True
        return out

    conn.execute("release savepoint fleet_list_tx")
    conn.commit()
    out["saved"] = True
    return out
