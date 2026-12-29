"""Run from the checkout with python -m unittest discover -s test -p chat_reader.py."""
import io
import json
import unittest

from scripts.chat_tokens import MAX_LINE, Rejected, parse, read_chat


def chat(**options):
    obj = {"messages": [{"role": "user", "content": "private question"}], **options}
    return json.dumps(obj, ensure_ascii=False).encode()


class Echo:
    def apply_chat_template(self, messages, **options):
        assert options == {"tokenize": True, "add_generation_prompt": True,
                           "return_dict": True, "padding": False, "truncation": False}
        return {"input_ids": [11, 42, len(messages[-1]["content"])]}


class ChatInput(unittest.TestCase):
    def test_bom_envelope_and_text(self):
        row = {"method": "POST", "url": "/v1/chat/completions", "custom_id": "secret",
               "model": "demo", "replica": 0, "cache_salt": "red",
               "body": json.loads(chat(model="demo", namespace="ticket", lora_id=7,
                                       messages=[{"role": "user", "content": "问题"}]))}
        stream = io.BytesIO(b"\xef\xbb\xbf" + json.dumps(row).encode() + b"\r\n\n" +
                            chat(model="demo"))
        result = []
        self.assertEqual(0, read_chat(stream, Echo(), result.append))
        self.assertEqual(result[0], ["row", 1, {"input_ids": [11, 42, 2], "model": "demo",
                         "replica": 0, "cache_salt": "red", "namespace": "ticket", "lora_id": 7}])
        self.assertEqual(result[1][1], 3)
        self.assertEqual(result[-1], ["done", 2])
        self.assertNotIn("secret", str(result))
        self.assertNotIn("private question", str(result))

    def test_unsupported_or_conflicting_requests(self):
        for raw in [b"null", b"[]", b"0", b"{", b'{"k":NaN}', b'{"k":1,"k":2}', b"\xff",
                    chat(tools=[]), chat(images=[]), chat(chat_template_kwargs={}),
                    chat(truncate_prompt_tokens=2), chat(add_generation_prompt=False),
                    chat(model=3.5), chat(lora_id=True), chat(namespace=2**53), chat(messages=[]),
                    chat(messages=[{"role": "assistant", "content": "unfinished"}]),
                    chat(messages=[{"role": "user", "content": []}]),
                    chat(messages=[{"role": "user", "content": "ok", "name": "x"}]),
                    b'{"url":"/v1/responses","body":' + chat() + b'}',
                    b'{"replica":true,"body":' + chat(replica=1) + b'}',
                    b'{"cache_salt":"other","body":' + chat(cache_salt="private") + b'}']:
            with self.subTest(raw=raw), self.assertRaises(Rejected):
                parse(raw)

    def test_partial_failure_sends_an_error_and_never_a_final_count(self):
        for bad, reason in [(b"!", "json"), (chat(tools=[]), "extensions"),
                            (chat(model="other"), "models"), (b" " * (MAX_LINE + 1), "size")]:
            result = []
            source = io.BytesIO(chat() + b"\n" + bad + b"\n")
            self.assertEqual(2, read_chat(source, Echo(), result.append))
            self.assertEqual(len(result), 2)
            self.assertEqual(result[-1], ["error", 2, reason])

    def test_template_errors_do_not_echo_inputs(self):
        class Broken:
            def apply_chat_template(self, messages, **_):
                raise RuntimeError(messages)
        result = []
        self.assertEqual(2, read_chat(io.BytesIO(chat()), Broken(), result.append))
        self.assertEqual(result, [["error", 1, "template"]])
