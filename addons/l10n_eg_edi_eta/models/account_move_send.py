from odoo import api, models


class AccountMoveSend(models.AbstractModel):
    _inherit = 'account.move.send'

    @api.model
    def is_eg_eta_edi_test_applicable(self, move):
        return (
            move.company_id.l10n_eg_edi_demo_mode
            and move.country_code == 'EG'
            and move.state == 'posted'
        )

    @api.model
    def is_eg_eta_edi_applicable(self, move):
        return (
            not move.company_id.l10n_eg_edi_demo_mode
            and move.country_code == 'EG'
            and move.state == 'posted'
        )

    def _get_all_extra_edis(self) -> dict:
        # EXTENDS 'account'
        res = super()._get_all_extra_edis()
        res.update({
            'eg_eta_edi_test': {
                'label': self.env._("To ETA (Testing)"),
                'is_applicable': self.is_eg_eta_edi_test_applicable,
                'help': self.env._("Send the e-invoice to Egyptian EDI (ETA) (Testing Mode)."),
            },
            'eg_eta_edi': {
                'label': self.env._("To ETA"),
                'is_applicable': self.is_eg_eta_edi_applicable,
                'help': self.env._("Send the e-invoice to Egyptian EDI (ETA)."),
            },
        })
        return res

    def _call_web_service_before_invoice_pdf_render(self, invoices_data):
        # EXTENDS 'account'
        super()._call_web_service_before_invoice_pdf_render(invoices_data)
        for invoice, invoice_data in invoices_data.items():
            if 'eg_eta_edi' in invoice_data['extra_edis'] or 'eg_eta_edi_test' in invoice_data['extra_edis']:
                invoice._l10n_eg_edi_sign_and_send_invoice()
        # eg_moves = invoices_data.keys().filtered(
        #     lambda m: 'eg_eta_edi' in invoices_data[m]['extra_edis'] or 'eg_eta_edi_test' in invoices_data[m]['extra_edis']
        # )
        # eg_moves._l10n_eg_edi_sign_and_send_invoice()

    @api.model
    def _get_alerts(self, moves, moves_data):
        # EXTENDS 'account'
        alerts = super()._get_alerts(moves, moves_data)
        eg_moves = moves.filtered(lambda m: 'eg_eta_edi' in moves_data[m]['extra_edis'] or 'eg_eta_edi_test' in moves_data[m]['extra_edis'])
        if not eg_moves:
            return alerts

        if (companies := eg_moves.company_id) and len(companies) > 1:
            alerts.update({
                'eg_eta_edi_multiple_companies': {
                    'level': 'danger',
                    'message': self.env._(
                        """Only invoices from one company can be signed at a time.
                        Please select invoices from a single company to sign and send to ETA.""",
                    ),
                },
            })
        elif not companies.l10n_eg_client_identifier or not companies.l10n_eg_client_secret:
            alerts.update({
                'eg_eta_edi_no_client_id_secret': {
                    'level': 'danger',
                    'message': self.env._(
                        "Please configure Client ID and Secret Key for the company %s.",
                        companies[0].name,
                    ),
                },
            })

        if not (thumb_drive := self.env['l10n_eg_edi.thumb.drive'].search(
            [('user_id', '=', self.env.user.id), ('company_id', '=', companies[0].id)],
        )):
            alerts.update({
                'eg_eta_edi_no_thumb_drive': {
                    'level': 'danger',
                    'message': self.env._(
                        "You need to configure a thumb drive for the company %s in order to sign invoices.",
                        companies[0].name,
                    ),
                },
            })
        # elif not thumb_drive.certificate:
        #     alerts.update({
        #         'eg_eta_edi_no_certificate': {
        #             'level': 'danger',
        #             'message': self.env._(
        #                 "Please configure certificate for the thumb drive for company %s to sign invoices.",
        #                 companies[0].name,
        #             ),
        #         },
        #     })

        if moves_without_tax := eg_moves.filtered(lambda m: m.invoice_line_ids.filtered(lambda line: not line.tax_ids)):
            alerts.update({
                'eg_eta_edi_no_tax_lines': {
                    'level': 'danger',
                    'message': self.env._(
                        "Please make sure that there is tax in each invoice lines.",
                    ),
                    'action_text': self.env._("View Invoices"),
                    'action': moves_without_tax._get_records_action(),
                },
            })
        return alerts
