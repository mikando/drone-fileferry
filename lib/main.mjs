import { Failure, run } from './upload.mjs';

try {
  await run(process.env);
  console.log(process.env.PLUGIN_OUTPUT_FILE
    ? 'FileFerry verified the upload and saved the download link.'
    : 'FileFerry verified the upload. Copy the link from Shared files in FileFerry.');
} catch (error) {
  console.error(error instanceof Failure ? error.message : 'FileFerry upload failed. Check workspace access and permissions.');
  process.exitCode = 1;
}
