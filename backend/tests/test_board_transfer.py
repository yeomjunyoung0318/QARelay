import socket
import sys
import unittest

from board_transfer_probe import LARGE, ORIGINAL, RERUN, expected_delivery, measure


class BoardTransferTests(unittest.TestCase):
    def test_direct_board_and_rerun_complete_with_the_default_client_buffer(self):
        results = measure()
        large_digests = []
        for result in results:
            with self.subTest(sample=result["sample"]):
                server = result["server"]
                self.assertTrue(expected_delivery(result), result)
                self.assertIsNone(result["encoding"])
                self.assertIsNone(result["transfer"])
                self.assertEqual(result["length"], server["declared"])
                self.assertEqual(server["bodyTimeout"], 5)
                self.assertTrue(server["handleClosed"])
                if result["sample"] == "abort":
                    continue
                self.assertTrue(result["eof"])
                self.assertEqual(server["shutdown"], socket.SHUT_WR)
                self.assertEqual(server["written"], result["length"])
                if result["path"] in (LARGE, RERUN):
                    self.assertTrue(result["oldEvidenceLinked"])
                    if sys.platform == "win32":
                        self.assertEqual(server["bodySendBuffer"], 0)
                    large_digests.append(result["sha256"])
                else:
                    self.assertEqual(server["bodySendBuffer"], server["initialSendBuffer"])
                    if result["path"] == ORIGINAL:
                        self.assertEqual(result["originalSha"], f"{1:040x}")
        self.assertEqual(len(large_digests), 11)
        self.assertEqual(len(set(large_digests)), 1)
