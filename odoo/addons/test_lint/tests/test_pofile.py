# -*- coding: utf-8 -*-
# Part of Odoo. See LICENSE file for full copyright and licensing details.

from collections import Counter

from odoo.modules import get_modules
from odoo.tests.common import tagged, TransactionCase
from odoo.tools.translate import translation_file_reader
from odoo.tools.misc import file_path


<<<<<<< 5eff0437a30a55d78c58d45054e0f8ae18cce20e
@tagged('at_install', '-post_install')  # LEGACY at_install
||||||| 6aca71c9522b3be5b221847e8b005f233d3ea872
=======
@no_retry
>>>>>>> e17ec4c03516b0c24a606860af21d841725abd36
class PotLinter(TransactionCase):
    def test_pot_duplicate_entries(self):
        def format(entry):
            # translation_file_reader only returns those three types
            if entry['type'] == 'model':
                return ('model', entry['name'], entry['imd_name'])
            elif entry['type'] == 'model_terms':
                return ('model_terms', entry['name'], entry['imd_name'], entry['src'])
            elif entry['type'] == 'code':
                return ('code', entry['src'])

        # retrieve all modules, and their corresponding POT file
        for module in get_modules():
            try:
                filename = file_path(f'{module}/i18n/{module}.pot')
            except FileNotFoundError:
                continue
            counts = Counter(map(format, translation_file_reader(filename)))
            duplicates = [key for key, count in counts.items() if count > 1]
            self.assertFalse(duplicates, "Duplicate entries found in %s" % filename)
