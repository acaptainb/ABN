from .bank import BankImporter
from .eld import EldImporter
from .fuel import MudflapImporter, TcsImporter
from .loads import ManualLoadsImporter, RelayImporter, RelayInvoiceImporter
from .tolls import TollImporter

IMPORTERS = {
    "relay": RelayImporter,
    "relay_invoice": RelayInvoiceImporter,
    "loads_manual": ManualLoadsImporter,
    "tcs": TcsImporter,
    "mudflap": MudflapImporter,
    "bank": BankImporter,
    "eld": EldImporter,
    "toll": TollImporter,
}
