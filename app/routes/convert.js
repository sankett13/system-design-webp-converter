const { Router } = require("express");
const multer = require("multer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const cache = require("../services/cache");
const queue = require("../services/queue");

const router = Router();

const storage = multer.diskStorage({
  destination: process.env.UPLOAD_DIR || "./app/uploads",
  filename: (req, file, cb) => {
    const hash = crypto.randomBytes(16).toString("hex");
    const ext = path.extname(file.originalname);
    cb(null, `${hash}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = [".png", ".jpg", ".jpeg", ".svg"];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) return cb(null, true);
    cb(new Error(`Unsupported format: ${ext}. Use PNG, JPG, JPEG, or SVG`));
  },
});

router.post("/", upload.single("image"), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "No image file provided" });

    const fileBuffer = fs.readFileSync(file.path);
    const fileHash = crypto
      .createHash("sha256")
      .update(fileBuffer)
      .digest("hex");

    const cached = await cache.get(fileHash);
    if (cached) {
      fs.unlinkSync(file.path);
      return res.json({
        source: "cache",
        message: "Image already converted",
        ...JSON.parse(cached),
      });
    }

    const job = await queue.enqueue(file.path, fileHash, {
      originalName: file.originalname,
      originalSize: file.size,
      mimeType: file.mimetype,
      clientIp: req.ip,
    });

    res.status(202).json({
      source: "queued",
      message: "Conversion job queued",
      job_id: job.id,
      status: "pending",
      poll_url: `/status/${job.id}`,
    });
  } catch (err) {
    console.error("Queue error:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get("/:jobId", async (req, res) => {
  try {
    const job = await queue.getQueue().getJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: "Job not found" });

    const state = await job.getState();
    const progress = job._progress || 0;
    const result = job.returnvalue;

    if (state === "failed") {
      return res.json({
        job_id: job.id,
        status: "failed",
        error: job.failedReason,
        progress,
      });
    }

    if (state === "completed" && result) {
      return res.json({
        job_id: job.id,
        status: "completed",
        progress: 100,
        ...result,
      });
    }

    res.json({ job_id: job.id, status: state, progress });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
