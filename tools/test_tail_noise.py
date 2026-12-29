"""末尾の長さ・短い無音で検出が変わらず、声や小さい息を残す回帰テスト。"""
import array
import math
import random
import unittest
from generate_audio import SAMPLE_RATE, trim_tail_noise


def tone(seconds, amplitude=9000):
    return [int(amplitude * math.sin(2 * math.pi * 180 * i / SAMPLE_RATE)) for i in range(int(seconds * SAMPLE_RATE))]


def noise(seconds, amplitude=24000):
    rng = random.Random(42)
    return [rng.randint(-amplitude, amplitude) for _ in range(int(seconds * SAMPLE_RATE))]


def pcm(samples):
    return array.array('h', samples).tobytes()


class TailNoiseTests(unittest.TestCase):
    def test_short_pause_and_mp3_padding_offsets(self):
        for offset in range(0, 480, 47):
            voice = tone(.8) + [0] * (960 + offset)
            source = pcm(voice + noise(.18) + [0] * (3600 + offset))
            result = trim_tail_noise(source)
            self.assertNotEqual(result, source)
            self.assertEqual(result[:int(.8 * SAMPLE_RATE) * 2], source[:int(.8 * SAMPLE_RATE) * 2])
            self.assertEqual(len(result), len(source))
            self.assertEqual(result, trim_tail_noise(result))

    def test_noise_with_quiet_hole_is_removed_in_one_pass(self):
        voice = tone(.8) + [400] * 960
        source = pcm(voice + noise(.06) + [200] * 480 + noise(.12) + [0] * 3600)
        clean = trim_tail_noise(source)
        self.assertNotEqual(clean, source)
        self.assertEqual(clean[len(voice) * 2:], bytes(len(source) - len(voice) * 2))
        self.assertEqual(clean, trim_tail_noise(clean))

    def test_preserves_voiced_ending(self):
        source = pcm(tone(.8) + [0] * 960 + tone(.2, 24000) + [0] * 3600)
        self.assertEqual(trim_tail_noise(source), source)

    def test_preserves_quiet_fricative(self):
        source = pcm(tone(.8) + [0] * 960 + noise(.2, 3500) + [0] * 3600)
        self.assertEqual(trim_tail_noise(source), source)

    def test_preserves_long_speech_and_silence(self):
        for samples in ([0] * 4800, tone(1.2), tone(.8) + [0] * 960 + noise(.5) + [0] * 3600):
            source = pcm(samples)
            self.assertEqual(trim_tail_noise(source), source)


if __name__ == '__main__':
    unittest.main()
