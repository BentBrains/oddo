# Part of Odoo. See LICENSE file for full copyright and licensing details.

{
    'name': 'Saudi Arabia - E-invoicing',
    'author': 'Odoo S.A.',
    'countries': ['sa'],
    'version': '0.3',
    'depends': [
        'account_edi_ubl_cii',
        'l10n_sa',
        'base_vat',
        'certificate',
    ],
    'summary': "E-Invoicing, Universal Business Language",
    'description': """
E-invoice implementation for Saudi Arabia; Integration with ZATCA
    """,
    'category': 'Accounting/Localizations/EDI',
    'license': 'LGPL-3',
    'data': [
        'data/ubl_21_zatca.xml',
        'data/res_country_data.xml',
        'data/transaction_type_data.xml',
        'wizard/l10n_sa_edi_otp_wizard.xml',
        'views/account_tax_views.xml',
        'views/account_journal_views.xml',
        'views/res_company_views.xml',
        'views/res_config_settings_view.xml',
        'views/report_invoice.xml',
<<<<<<< 51b3e69f42cb52738abe41b92a4e2a5991bb92d5
        'views/account_move_views.xml',
||||||| 7e95d32d669a7ee7c50b5e665697cb577be0af93
=======
        'views/portal_address_templates.xml',
>>>>>>> ce63363819b043a741a65fb26d631bcc866e8850
        'views/report_templates.xml',
        'security/ir.access.csv',
    ],
    'assets': {
        'web.assets_frontend': [
            'l10n_sa_edi/static/src/interactions/**/*',
        ],
        'web.assets_backend': [
<<<<<<< 51b3e69f42cb52738abe41b92a4e2a5991bb92d5
            'l10n_sa_edi/static/src/**',
        ]
||||||| 7e95d32d669a7ee7c50b5e665697cb577be0af93
            'l10n_sa_edi/static/src/scss/form_view.scss',
        ]
=======
            'l10n_sa_edi/static/src/scss/form_view.scss',
        ],
>>>>>>> ce63363819b043a741a65fb26d631bcc866e8850
    }
}
