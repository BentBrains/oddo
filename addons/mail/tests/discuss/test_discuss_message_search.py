from odoo.tests import TransactionCase, tagged


@tagged("post_install", "-at_install")
class TestDiscussMessageSearch(TransactionCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.channel = cls.env["discuss.channel"].create(
            {
                "name": "Test Search Channel",
                "channel_type": "channel",
            },
        )
        cls.MailMessage = cls.env["mail.message"]

        message_body = [
            '<p>"hello world"</p>',
            "<p>it's a test</p>",
            "<p>java`script</p>",
            "<p>&lt;hii&gt;</p>",
        ]

        payloads = []
        for body in message_body:
            payloads.append(
                {
                    "model": "discuss.channel",
                    "res_id": cls.channel.id,
                    "message_type": "comment",
                    "body": body,
                },
            )

        created_messages = cls.MailMessage.create(payloads)

        cls.messages = {}
        for message in created_messages:
            cls.messages[message.body] = message

    def _search(self, search_term):
        result = self.MailMessage._message_fetch(
            domain=[],
            thread=self.channel,
            search_term=search_term,
        )
        return result["messages"]

    def test_message_search(self):
        test_cases = [
            ("&quot;hello world&quot;", '<p>"hello world"</p>'),
            ("it&#x27;s", "<p>it's a test</p>"),
            ("java&#x60;script", "<p>java`script</p>"),
            ("&lt;hii&gt;", "<p>&lt;hii&gt;</p>"),
        ]

        for search_term, body_key in test_cases:
            with self.subTest():
                self.assertIn(
                    self.messages[body_key],
                    self._search(search_term),
                )
