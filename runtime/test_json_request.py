import io
import json
import os
import unittest
from unittest.mock import patch
from agent_loop import OpenAIModel

class RequestContract(unittest.TestCase):
    def test_skill_requests_explicitly_require_json(self):
        def receive(request, timeout):
            body=json.loads(request.data)
            self.assertEqual(body["response_format"],{"type":"json_object"})
            self.assertIn("JSON",body["messages"][0]["content"])
            return io.BytesIO(b'{"choices":[{"message":{"content":"{}"}}]}')
        with patch.dict(os.environ,OPENAI_API_KEY="fixture"), patch("urllib.request.urlopen",side_effect=receive):
            model=OpenAIModel()
            for role in ("topic_action","topic_check","topic_write","reply_check","baseline"):
                with self.subTest(role=role):
                    self.assertEqual(model(role,{}),{})
