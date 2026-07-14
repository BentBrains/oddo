import types

from odoo.orm.table_objects import Constraint, Index, UniqueIndex
from odoo.tests import TransactionCase
from odoo.tools import ReadonlyDict, frozendict

immutable_types = (
    int,
    float,
    complex,
    bool,
    tuple,
    range,
    str,
    bytes,
    frozenset,
    frozendict,
    ReadonlyDict,
    types.NoneType,
    types.FunctionType,
    types.MethodType,
    property,
    Constraint,
    Index,
    UniqueIndex,
)

class TestMutableClassAttr(TransactionCase):
    def test_mutable_class_attr(self):
        seen = set()
        for cls in self.env.registry.values():
            for attr_name in dir(cls):
                if attr_name.endswith('__'):
                    continue
                attr_type = type(getattr(cls, attr_name))
                if attr_type in immutable_types:
                    continue
                if attr_type.__module__.startswith('odoo.orm.fields'):
                    continue
                for base_cls in reversed(cls.mro()):
                    if (str(base_cls), attr_type) in seen:
                        break
                    if hasattr(base_cls, attr_name):
                        seen.add((str(base_cls), attr_name))
                        break
