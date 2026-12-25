---
name: FileFerry
description: Share a build artifact or report through an expiring download link with optional password protection.
author: Tiny Smart Apps
tags: [publish, artifacts, file-sharing, release]
icon: https://raw.githubusercontent.com/mikando/drone-fileferry/main/fileferry.svg
containerImage: docker.io/drakan05/drone-fileferry
containerImageUrl: https://hub.docker.com/r/drakan05/drone-fileferry
url: https://github.com/mikando/drone-fileferry
---

Give a tester access to a release preview without inviting them to your CI project. The plugin uploads one file from the workspace to [FileFerry](https://fileferry.tinysmartapps.com/) and checks the SHA-256 digest before publishing the link.

## Share a preview on a Git tag

1. In a FileFerry client, open **Settings → Upload token** and copy the upload token.
2. Create a Woodpecker repository secret named `fileferry_token`. Limit it to trusted tag builds and the FileFerry plugin image.
3. Save this workflow as `.woodpecker.yaml`. When you push a tag, it packages a small archive and shares it for one day. Each successful upload uses FileFerry credits.

```yaml
when:
  - event: tag

steps:
  - name: package
    image: docker.io/library/alpine:3.22
    commands:
      - mkdir -p dist
      - echo 'Woodpecker release preview' > dist/README.txt
      - tar -czf dist/preview.tar.gz -C dist README.txt

  - name: share
    image: docker.io/drakan05/drone-fileferry:1.0.0
    settings:
      token:
        from_secret: fileferry_token
      file: dist/preview.tar.gz
      keep_for_days: 1
      direct_download: false
```

Open **Shared files** in FileFerry with the account that issued the token to copy the download link. For your own build, replace the package step and set `file` to the artifact path. The Docker image supports Linux amd64 and arm64.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `token` | Required | FileFerry upload token supplied via `from_secret`. |
| `file` | Required | Relative path to one non-empty regular file in the workspace. Archive a directory first. |
| `keep_for_days` | `1` | Number of days before the link expires, from 1 to 365. |
| `direct_download` | `false` | Skip the landing page when possible. Password checks still apply. |
| `password` | Unset | Separate download password from a secret. Omit for a link without password protection. |
| `logo_url` | Unset | Public HTTPS image URL for the download page. |
| `output_file` | Unset | New file name in the working directory for the private download URL. Existing files are never overwritten. |

## Use the link in a later step

Add the following under the share step's `settings` to protect the download with a separate password and save the URL in the workspace. Create the second secret first.

```yaml
password:
  from_secret: fileferry_download_password
output_file: fileferry-url.txt
```

The container runs as UID 1000. This user needs read access to the artifact and write access to the working directory when saving the link. A later step in the same workflow running as the same user can read the file (mode `0600`). Keep the URL and password out of build logs, caches and published artifacts.
