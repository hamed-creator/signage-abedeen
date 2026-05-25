const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");

const app = express();
const PORT = 3000;

// --- MIDDLEWARE ---
app.use(express.json());
app.use("/media", express.static(path.join(__dirname, "media")));
app.use(express.static(path.join(__dirname, "public")));

// --- STATE ---
let tvState = {};

// --- UPLOAD CONFIG ---
const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/webm",
  "video/ogg",
];

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, "media"));
  },
  filename: (req, file, cb) => {
    // Sanitize: strip anything that isn't alphanumeric, dot, dash, underscore
    const safe = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
    cb(null, safe);
  },
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        Object.assign(new Error(`Unsupported file type: ${file.mimetype}`), {
          status: 400,
        }),
      );
    }
  },
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB cap
});

// --- CONTRACTS ---

function assertValidTvId(tvId) {
  if (!tvId || typeof tvId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(tvId))
    throw Object.assign(new Error(`Invalid tvId: "${tvId}"`), { status: 400 });
}

function assertValidUpdate(body) {
  const VALID_TYPES = ["video", "image", "none"];
  if (!VALID_TYPES.includes(body.type))
    throw Object.assign(new Error(`Invalid type: "${body.type}"`), {
      status: 400,
    });
  if (
    body.type !== "none" &&
    (typeof body.src !== "string" || !body.src.trim())
  )
    throw Object.assign(new Error("src required when type is not 'none'"), {
      status: 400,
    });
}

function assertTvStateInvariant(state) {
  if (typeof state !== "object" || Array.isArray(state) || state === null)
    throw new Error("INVARIANT VIOLATION: tvState is corrupted");
  for (const [id, val] of Object.entries(state)) {
    if (!val || typeof val.type !== "string" || typeof val.src !== "string")
      throw new Error(`INVARIANT VIOLATION: malformed entry for ${id}`);
  }
}

function assertValidTvEntry(entry) {
  if (typeof entry.type !== "string" || typeof entry.src !== "string")
    throw new Error("POSTCONDITION FAILED: response shape invalid");
}

// --- API ROUTES ---

// Get status of ALL TVs (for the admin dashboard)
app.get("/api/status", (req, res) => res.json(tvState));

// TVs call this to see what they should play (auto-registration included)
app.get("/api/status/:tvId", (req, res, next) => {
  try {
    // PRECONDITION: tvId must be a safe alphanumeric identifier
    assertValidTvId(req.params.tvId);

    const tvId = req.params.tvId;
    if (!tvState[tvId]) {
      tvState[tvId] = { type: "none", src: "" };
      console.log(`New TV detected: ${tvId}`);
    }

    // INVARIANT: state must remain well-formed after mutation
    assertTvStateInvariant(tvState);

    const response = tvState[tvId];

    // POSTCONDITION: response must always have type and src as strings
    assertValidTvEntry(response);

    res.json(response);
  } catch (err) {
    next(err);
  }
});

// Admin calls this to update a TV
app.post("/api/update/:tvId", (req, res, next) => {
  try {
    // PRECONDITIONS
    assertValidTvId(req.params.tvId);
    assertValidUpdate(req.body);

    const tvId = req.params.tvId;
    const { type, src } = req.body;

    tvState[tvId] = { type, src: src ?? "" };
    console.log(`Updated ${tvId} to play ${src}`);

    // INVARIANT: state must remain well-formed after mutation
    assertTvStateInvariant(tvState);

    // POSTCONDITION: the saved state must reflect what was sent
    if (tvState[tvId].type !== type)
      throw new Error("POSTCONDITION FAILED: state not persisted correctly");

    res.json({ success: true, state: tvState[tvId] });
  } catch (err) {
    next(err);
  }
});

// Media scanner — get a list of all files in the media folder
app.get("/api/media", (req, res) => {
  const mediaPath = path.join(__dirname, "media");
  fs.readdir(mediaPath, (err, files) => {
    if (err) {
      console.error("Could not read media folder:", err);
      return res.json([]);
    }
    res.json(files.filter((f) => !f.startsWith(".")));
  });
});

// Upload one or more files into /media
app.post("/api/media/upload", upload.array("files"), (req, res, next) => {
  try {
    // PRECONDITION: at least one file must have been received
    if (!req.files || req.files.length === 0)
      throw Object.assign(new Error("No files received"), { status: 400 });

    const uploaded = req.files.map((f) => ({
      name: f.filename,
      size: f.size,
      type: f.mimetype,
      src: `/media/${f.filename}`,
    }));

    // POSTCONDITION: every uploaded file must exist on disk
    for (const f of uploaded) {
      const fullPath = path.join(__dirname, "media", f.name);
      if (!fs.existsSync(fullPath))
        throw new Error(
          `POSTCONDITION FAILED: file not found after upload: ${f.name}`,
        );
    }

    console.log(
      `Uploaded ${uploaded.length} file(s):`,
      uploaded.map((f) => f.name).join(", "),
    );
    res.json({ success: true, files: uploaded });
  } catch (err) {
    next(err);
  }
});

// Delete a file from /media
app.delete("/api/media/:filename", (req, res, next) => {
  try {
    const filename = req.params.filename;

    // PRECONDITION: filename must be safe (no path traversal)
    if (!filename || !/^[a-zA-Z0-9._\-]+$/.test(filename))
      throw Object.assign(new Error(`Invalid filename: "${filename}"`), {
        status: 400,
      });

    const filePath = path.join(__dirname, "media", filename);

    // PRECONDITION: file must exist
    if (!fs.existsSync(filePath))
      throw Object.assign(new Error(`File not found: "${filename}"`), {
        status: 404,
      });

    fs.unlinkSync(filePath);

    // POSTCONDITION: file must no longer exist
    if (fs.existsSync(filePath))
      throw new Error(
        `POSTCONDITION FAILED: file still exists after delete: ${filename}`,
      );

    console.log(`Deleted media file: ${filename}`);
    res.json({ success: true, deleted: filename });
  } catch (err) {
    next(err);
  }
});

// --- HTML PAGE ROUTES ---

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

app.get("/player/:tvId", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "player.html"));
});

// --- CENTRAL ERROR HANDLER ---
app.use((err, req, res, next) => {
  // Multer file size error
  if (err.code === "LIMIT_FILE_SIZE")
    return res.status(400).json({ error: "File too large (max 500 MB)" });

  const status = err.status || 500;
  const isInvariant = err.message.startsWith("INVARIANT");
  if (isInvariant)
    console.error("🔴 INVARIANT VIOLATION — system in bad state:", err.message);
  res.status(status).json({ error: err.message });
});

// --- START SERVER ---
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
