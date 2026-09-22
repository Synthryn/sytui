import unittest

import sytui


class NativeErrorContractTests(unittest.TestCase):
    def test_runtime_error_code_is_read_only_without_changing_text_or_type(self):
        session = sytui.create_session()
        with self.assertRaises(sytui.SytuiError) as caught:
            session.submit(b"not a batch")

        error = caught.exception
        self.assertIsInstance(error, RuntimeError)
        self.assertEqual(error.code, "runtime.protocol")
        self.assertTrue(str(error).startswith("runtime.protocol: "))
        with self.assertRaises(AttributeError):
            error.code = "runtime.changed"
        self.assertEqual(error.code, "runtime.protocol")

    def test_local_error_code_does_not_change_text(self):
        session = sytui.create_session()
        session.close()
        with self.assertRaises(sytui.SytuiError) as caught:
            session.submit(b"")

        self.assertEqual(caught.exception.code, "runtime.invalid_state")
        self.assertEqual(str(caught.exception), "runtime.invalid_state: session is already closed")

    def test_manually_constructed_error_has_a_stable_fallback_code(self):
        error = sytui.SytuiError("manual error")
        self.assertEqual(error.code, "runtime.unknown")
        with self.assertRaises(AttributeError):
            error.code = "runtime.changed"
