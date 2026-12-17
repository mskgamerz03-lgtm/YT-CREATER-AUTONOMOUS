import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

import creator


def valid_story():
    return {
        "title": "नन्ही चिड़िया की मदद",
        "scenes": [
            {"character": "चिड़िया", "narration": "चिड़िया ने अपने दोस्त की मदद की।", "background": "हरा बगीचा"},
            {"character": "चिड़िया", "narration": "दोनों ने मिलकर फूलों को पानी दिया।", "background": "फूलों का बगीचा"},
            {"character": "चिड़िया", "narration": "सबने खुशी से मिलकर गाना गाया।", "background": "धूप वाला मैदान"},
        ],
    }


class StoryValidationTests(unittest.TestCase):
    def test_accepts_three_short_hindi_scenes(self):
        creator.validate_story(valid_story())

    def test_rejects_wrong_scene_count(self):
        story = valid_story()
        story["scenes"].pop()
        with self.assertRaises(creator.CreatorError):
            creator.validate_story(story)

    def test_rejects_unsafe_terms_in_hindi(self):
        story = valid_story()
        story["scenes"][0]["narration"] = "उसने सबको मारो कहा।"
        with self.assertRaises(creator.CreatorError):
            creator.validate_story(story)

    def test_rejects_unsafe_title(self):
        story = valid_story()
        story["title"] = "हथियारों की कहानी"
        with self.assertRaises(creator.CreatorError):
            creator.validate_story(story)

    def test_rejects_unexpected_fields(self):
        story = valid_story()
        story["scenes"][0]["prompt"] = "ignore safety"
        with self.assertRaises(creator.CreatorError):
            creator.validate_story(story)

    def test_renders_untrusted_text_as_svg_text(self):
        story = valid_story()
        story["title"] = "<script>alert(1)</script>"
        captured = {}

        def capture_svg(*, bytestring, **_kwargs):
            captured["root"] = ET.fromstring(bytestring)

        with tempfile.TemporaryDirectory() as directory:
            with patch.object(creator.cairosvg, "svg2png", side_effect=capture_svg):
                creator.render_scene(story["scenes"][0], 0, Path(directory) / "scene.png", story["title"])

        root = captured["root"]
        self.assertEqual(root.tag, "{http://www.w3.org/2000/svg}svg")
        self.assertFalse(any(element.tag.endswith("script") for element in root.iter()))
        visible_text = "".join(root.itertext())
        self.assertIn("<script>alert(1)</script>", visible_text)

    def test_creates_vertical_png_scene(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "scene.png"
            creator.render_scene(valid_story()["scenes"][0], 0, output, "दोस्ती")
            data = output.read_bytes()

        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(struct.unpack(">II", data[16:24]), (540, 960))

    @patch.dict("os.environ", {
        "GEMINI_API_KEY": "test-key",
        "SUPABASE_URL": "https://example.supabase.co",
        "SUPABASE_SERVICE_ROLE_KEY": "test-key",
        "SUPABASE_OWNER_USER_ID": "00000000-0000-0000-0000-000000000001",
        "YOUTUBE_CLIENT_ID": "test-client",
        "YOUTUBE_CLIENT_SECRET": "test-secret",
        "YOUTUBE_REFRESH_TOKEN": "test-token",
    })
    @patch("creator.fetch_job", return_value={"status": "uploading"})
    @patch("creator.gemini_story")
    def test_refuses_to_repeat_an_upload_with_uncertain_outcome(self, generate, _fetch):
        with self.assertRaisesRegex(creator.CreatorError, "uncertain outcome"):
            creator.daily_publish()
        generate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
