# FileFerry for Drone, Woodpecker and Harness CI

Share a release archive, installer or report with someone outside your CI project. The plugin uploads one file to [FileFerry](https://fileferry.tinysmartapps.com/), checks its SHA-256 digest and creates an expiring download link.

## Drone

1. Open **Settings → Upload token** in a FileFerry client and copy the upload token.
2. Save it as a Drone repository secret named `fileferry_token`. Restrict access to trusted builds.
3. Add the following step after the step that creates `dist/release.tar.gz` in the shared workspace.

```yaml
- name: share
  image: drakan05/drone-fileferry:1.0.0
  settings:
    token:
      from_secret: fileferry_token
    file: dist/release.tar.gz
    keep_for_days: 30
    direct_download: false
```

The [complete Drone example](examples/.drone.yml) creates a small archive and shares it on a Git tag. To get the link, open **Shared files** in FileFerry with the account that supplied the token. Each successful upload uses credits.

## Woodpecker CI

Save the upload token as a repository secret named `fileferry_token` for trusted tag builds. Copy [the example workflow](examples/.woodpecker.yaml) to `.woodpecker.yaml` in your repository. A Git tag triggers a one-day release preview. See [Woodpecker settings and output](docs.md) for password protection and passing the link to another step.

## Harness CI

Add a Plugin step after packaging in the same CI stage. Replace `account.dockerhub` with your Docker connector and create the text secret `fileferry_token`. See [the step definition](examples/harness.yaml) and [Harness plugin settings](https://developer.harness.io/docs/continuous-integration/use-ci/use-drone-plugins/run-a-drone-plugin-in-ci/).

```yaml
- step:
    type: Plugin
    name: Share release
    identifier: share_release
    spec:
      connectorRef: account.dockerhub
      image: drakan05/drone-fileferry:1.0.0
      settings:
        token: <+secrets.getValue("fileferry_token")>
        file: dist/release.tar.gz
        keep_for_days: "30"
        direct_download: "false"
```

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `token` | Required | Upload token from your CI secret store. |
| `file` | Required | One non-empty regular file inside the working directory, given as a relative path. Archive directories first. |
| `keep_for_days` | `1` | Whole days before expiration, from 1 to 365. |
| `direct_download` | `false` | Skip the landing page when possible. Password checks still apply. |
| `password` | Unset | Separate download password from a secret. Omit for a link without password protection. An explicitly empty value fails validation. |
| `logo_url` | Unset | Public HTTPS image URL for the download page. |
| `output_file` | Unset | New file name at the working directory root for the private link. Existing files are never overwritten. |

For a password-protected Drone share, add these entries under `settings` and make sure the secret is available to the build.

```yaml
password:
  from_secret: fileferry_download_password
output_file: fileferry-url.txt
```

The container runs as UID 1000. The artifact must be readable by this user. When using `output_file`, the directory must also be writable. A later step running with the same UID can read the URL from the file (mode `0600`). Keep it out of logs, caches and published artifacts. Delete the file after use.

Uploads use chunks of up to 4 MiB. Only the hash lookup retries transient failures. If a job loses its connection during publication, check **Shared files** before running it again.

## Local checks

```sh
docker build --target test -t drone-fileferry-test .
docker build -t drakan05/drone-fileferry:1.0.0 .
drone lint examples/.drone.yml
```

The test target uses a simulated API and requires no credentials. To run the example with a real account, use the Drone CLI from a disposable checkout with Docker access. Supply a protected environment file outside the checkout containing `fileferry_token=YOUR_UPLOAD_TOKEN`. This creates a real 30-day share.

```sh
drone exec --pipeline share-release --event tag --secret-file /path/to/secrets.env examples/.drone.yml
```

## License

[MIT](LICENSE)
