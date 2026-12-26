const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const youtubedl = require('yt-dlp-exec');
const ffmpegPath = require('ffmpeg-static');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function validateVideoUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function detectPlatform(urlStr, extractorKey) {
  if (extractorKey) {
    const key = extractorKey.toLowerCase();
    if (key.includes('youtube')) return 'YouTube';
    if (key.includes('facebook')) return 'Facebook';
    if (key.includes('instagram')) return 'Instagram';
    if (key.includes('tiktok')) return 'TikTok';
    return extractorKey;
  }
  const lower = urlStr.toLowerCase();
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'YouTube';
  if (lower.includes('facebook.com') || lower.includes('fb.watch')) return 'Facebook';
  if (lower.includes('instagram.com')) return 'Instagram';
  if (lower.includes('tiktok.com')) return 'TikTok';
  return 'Video';
}

function formatDuration(seconds) {
  if (!seconds || Number.isNaN(Number(seconds))) return '';
  const total = Math.floor(Number(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function sanitizeFilename(name) {
  const cleaned = (name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'video';
}

app.post('/api/info', async (req, res) => {
  const validUrl = validateVideoUrl(req.body?.url);
  if (!validUrl) {
    return res.status(400).json({ error: 'الرابط غير صالح. تأكد من إدخال رابط يبدأ بـ http أو https.' });
  }

  try {
    const info = await youtubedl(validUrl, {
      dumpSingleJson: true,
      noWarnings: true,
      noCallHome: true,
      noPlaylist: true,
      skipDownload: true
    });

    const formats = Array.isArray(info.formats) ? info.formats : [];
    const maxUnder720 = formats
      .map((f) => f.height || 0)
      .filter((h) => h > 0 && h <= 720)
      .sort((a, b) => b - a)[0];

    return res.json({
      title: info.title || 'فيديو بدون عنوان',
      thumbnail: info.thumbnail || '',
      duration: formatDuration(info.duration),
      uploader: info.uploader || info.channel || '',
      platform: detectPlatform(validUrl, info.extractor_key),
      quality: maxUnder720 ? `${maxUnder720}p` : '720p (أو أعلى متاح)'
    });
  } catch (err) {
    console.error('Info error:', err?.stderr || err?.message || err);
    return res.status(422).json({
      error: 'تعذر جلب بيانات الفيديو. تأكد أن الفيديو عام وليس خاصاً أو محذوفاً.'
    });
  }
});

app.get('/api/download', async (req, res) => {
  const validUrl = validateVideoUrl(req.query?.url);
  if (!validUrl) {
    return res.status(400).json({ error: 'الرابط غير صالح.' });
  }

  const baseTemp = path.join(os.tmpdir(), `vd-${crypto.randomUUID()}`);
  const outputTemplate = `${baseTemp}.%(ext)s`;
  let downloadedFile = null;

  const cleanup = () => {
    if (downloadedFile && fs.existsSync(downloadedFile)) {
      fs.unlink(downloadedFile, () => {});
    }
    const fallbackMp4 = `${baseTemp}.mp4`;
    if (fs.existsSync(fallbackMp4)) {
      fs.unlink(fallbackMp4, () => {});
    }
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      cleanup();
    }
  });

  try {
    await youtubedl(validUrl, {
      format: 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720][ext=mp4]/best[height<=720]/best',
      mergeOutputFormat: 'mp4',
      ffmpegLocation: ffmpegPath,
      noPlaylist: true,
      noWarnings: true,
      noCallHome: true,
      output: outputTemplate
    });

    const expectedMp4 = `${baseTemp}.mp4`;
    if (fs.existsSync(expectedMp4)) {
      downloadedFile = expectedMp4;
    } else {
      const dir = os.tmpdir();
      const prefix = path.basename(baseTemp);
      const match = fs.readdirSync(dir).find((f) => f.startsWith(prefix));
      if (match) {
        downloadedFile = path.join(dir, match);
      }
    }

    if (!downloadedFile || !fs.existsSync(downloadedFile)) {
      return res.status(500).json({ error: 'فشل تجهيز ملف الفيديو.' });
    }

    const ext = path.extname(downloadedFile) || '.mp4';
    const safeTitle = sanitizeFilename(req.query?.title);
    const filename = `${safeTitle}-720p${ext}`;

    res.download(downloadedFile, filename, (err) => {
      cleanup();
      if (err && !res.headersSent) {
        console.error('Send error:', err);
      }
    });
  } catch (err) {
    cleanup();
    console.error('Download error:', err?.stderr || err?.message || err);
    if (!res.headersSent) {
      return res.status(422).json({
        error: 'فشل تحميل الفيديو. تأكد من الرابط أو أن الفيديو متاح للتحميل.'
      });
    }
  }
});

app.listen(PORT, () => {
  console.log(`Video Downloader running at http://localhost:${PORT}`);
});
