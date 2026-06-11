from odoo import models


class BaseDocumentLayout(models.TransientModel):
    _inherit = 'base.document.layout'

    def _get_preview_template(self):
        if (
            self.env.context.get('active_model') == 'account.move'
            and self.env.context.get('report_action', {}).get('report_name')
            == 'l10n_in.report_self_invoice'
        ):
            return 'l10n_in.report_self_invoice'
        return super()._get_preview_template()
