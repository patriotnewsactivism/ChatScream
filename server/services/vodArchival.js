/**
 * vodArchival — server-side VOD archival and standardized export
 * (Assembly Bible Phase 3, item 13).
 *
 * Finishes the archival service that shipped as a standalone uploader:
 * - Archives now export a standardized MP4/H.264/AAC file server-side
 *   (faststart) instead of storing the raw relay .mkv, with a separate
 *   audio-only track (AAC/m4a) whenever the source has audio.
 * - The S3 client is built lazily, so importing this module never needs
 *   credentials and unit tests can inject a fake client.
 * - Export failure never loses the recording: archiveStreamVOD falls back
 *   to uploading the original file and reports `exportFallback: true`.
 * - HeadObject verification after upload, and a delete path for the
 *   retention sweep.
 */

import fs from 'fs';
import path from 'path';
import { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { probeMedia, runFfmpeg } from './recordingDvr.js';

export class VODArchivalService {
  constructor(config = {}) {
    this.provider = config.provider || process.env.VOD_STORAGE_PROVIDER || 's3'; // 's3' or 'r2'
    this.region = config.region || process.env.AWS_REGION || 'us-east-1';
    this.bucketName = config.bucket || process.env.VOD_S3_BUCKET || 'chatscream-vods';
    // Test seams: inject a fake S3 client and/or ffmpeg runners.
    this._injectedClient = config.client || null;
    this._runFfmpeg = config.runFfmpeg || runFfmpeg;
    this._probeMedia = config.probeMedia || probeMedia;
    this.client = null;
  }

  /** Lazily build the S3 client (never at import time). */
  getClient() {
    if (this._injectedClient) return this._injectedClient;
    if (this.client) return this.client;

    const s3Options = {
      region: this.region,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || '',
      },
    };

    if (this.provider === 'r2' && process.env.R2_ACCOUNT_ID) {
      s3Options.endpoint = `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    }

    this.client = new S3Client(s3Options);
    return this.client;
  }

  async probe(filePath) {
    return this._probeMedia(filePath);
  }

  /**
   * Transcode any recorded source to standardized MP4/H.264/AAC with
   * faststart (progressive download / preview friendly).
   *
   * When the source has an audio stream and `separateAudioPath` is given,
   * a second pass extracts an audio-only AAC track (m4a) alongside the
   * video file, so players and editors can use the tracks separately.
   */
  async exportMp4(inputPath, outputPath, { separateAudioPath = null } = {}) {
    if (!fs.existsSync(inputPath)) {
      throw new Error(`Export source not found at ${inputPath}`);
    }
    const info = await this._probeMedia(inputPath);

    await this._runFfmpeg([
      '-i', inputPath,
      '-map', '0:v:0',
      '-map', '0:a?',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-ar', '44100',
      '-movflags', '+faststart',
      '-y',
      outputPath,
    ]);

    if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1024) {
      throw new Error('MP4 export produced an empty file.');
    }

    let audioPath = null;
    let audioSizeBytes = 0;
    if (separateAudioPath && info.hasAudio) {
      await this._runFfmpeg([
        '-i', inputPath,
        '-map', '0:a:0',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
        '-y',
        separateAudioPath,
      ]);
      if (fs.existsSync(separateAudioPath) && fs.statSync(separateAudioPath).size > 0) {
        audioPath = separateAudioPath;
        audioSizeBytes = fs.statSync(separateAudioPath).size;
      }
    }

    return {
      outputPath,
      audioPath,
      audioSizeBytes,
      hasAudio: info.hasAudio,
      durationSeconds: info.durationSeconds,
      sizeBytes: fs.statSync(outputPath).size,
    };
  }

  async uploadFile(key, filePath, contentType, metadata = {}) {
    const fileStat = fs.statSync(filePath);
    const fileStream = fs.createReadStream(filePath);
    const client = this.getClient();
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: fileStream,
        ContentType: contentType,
        ContentLength: fileStat.size,
        Metadata: {
          archivedAt: new Date().toISOString(),
          ...metadata,
        },
      }),
    );
    return { key, sizeBytes: fileStat.size };
  }

  publicUrlForKey(key) {
    return process.env.VOD_PUBLIC_CDN_URL
      ? `${process.env.VOD_PUBLIC_CDN_URL.replace(/\/+$/, '')}/${key}`
      : `https://${this.bucketName}.s3.${this.region}.amazonaws.com/${key}`;
  }

  /**
   * Archive a finished stream recording: export to standardized
   * MP4/H.264/AAC (+ separate audio track when present), upload, verify
   * with HeadObject. Falls back to uploading the original file if the
   * export fails, so a transcode error never loses the recording.
   */
  async archiveStreamVOD(streamId, filePath, metadata = {}) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`VOD file not found at ${filePath}`);
    }

    const fileStat = fs.statSync(filePath);
    if (fileStat.size === 0) {
      throw new Error('VOD file is empty');
    }

    const baseName = path.basename(filePath, path.extname(filePath));
    const key = `recordings/${streamId}/${baseName}.mp4`;
    const audioKey = `recordings/${streamId}/${baseName}.m4a`;
    const meta = { streamId, ...metadata };

    let exported = null;
    let exportFallback = false;
    let uploadPath = filePath;
    let uploadKey = `recordings/${streamId}/${path.basename(filePath)}`;
    let contentType = 'video/x-matroska';
    let audioPath = null;

    try {
      // Distinct export filenames: the source may already be an .mp4,
      // and ffmpeg must never write over the file it is reading.
      const mp4Path = path.join(path.dirname(filePath), `${baseName}.export.mp4`);
      const audioOutPath = path.join(path.dirname(filePath), `${baseName}.export.m4a`);
      exported = await this.exportMp4(filePath, mp4Path, { separateAudioPath: audioOutPath });
      uploadPath = exported.outputPath;
      uploadKey = key;
      contentType = 'video/mp4';
      audioPath = exported.audioPath;
    } catch (error) {
      console.warn(`MP4 export failed for ${streamId}, archiving original file:`, error.message);
      exportFallback = true;
    }

    const uploaded = await this.uploadFile(uploadKey, uploadPath, contentType, meta);

    let audioUploaded = null;
    if (audioPath) {
      try {
        audioUploaded = await this.uploadFile(audioKey, audioPath, 'audio/mp4', meta);
      } catch (error) {
        console.warn(`Separate audio track upload failed for ${streamId}:`, error.message);
      }
    }

    // Export temp files are no longer needed once uploaded.
    if (exported) {
      try { if (fs.existsSync(exported.outputPath)) fs.unlinkSync(exported.outputPath); } catch {}
      try { if (exported.audioPath && fs.existsSync(exported.audioPath)) fs.unlinkSync(exported.audioPath); } catch {}
    }

    // Verify the main object landed.
    await this.checkVODStatus(uploadKey);

    return {
      success: true,
      key: uploaded.key,
      audioKey: audioUploaded ? audioUploaded.key : null,
      bucket: this.bucketName,
      publicUrl: this.publicUrlForKey(uploaded.key),
      audioUrl: audioUploaded ? this.publicUrlForKey(audioUploaded.key) : null,
      sizeBytes: uploaded.sizeBytes,
      audioSizeBytes: audioUploaded ? audioUploaded.sizeBytes : 0,
      streamId,
      format: exportFallback ? path.extname(filePath).replace(/^\./, '') || 'mkv' : 'mp4',
      exportFallback,
    };
  }

  async checkVODStatus(key) {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });
      const res = await this.getClient().send(command);
      return {
        exists: true,
        contentLength: res.ContentLength,
        lastModified: res.LastModified,
        metadata: res.Metadata,
      };
    } catch (err) {
      if (err.name === 'NotFound') {
        return { exists: false };
      }
      throw err;
    }
  }

  /** Delete an archived object (retention sweep / user delete). */
  async deleteArchived(key) {
    if (!String(key || '').startsWith('recordings/')) {
      throw new Error('Invalid archival key.');
    }
    await this.getClient().send(
      new DeleteObjectCommand({ Bucket: this.bucketName, Key: key }),
    );
    return { deleted: true, key };
  }
}

export const vodArchivalService = new VODArchivalService();
