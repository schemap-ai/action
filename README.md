![schemap action](.github/og.png)

# schemap pull request action

Checks the [schemap](https://schemap.marlonmartin.com) maps a pull request changes, and comments on the pull request with a preview image, a link to the interactive map, what changed and any problems. One comment per pull request, updated on every push. An invalid map fails the check.

```yaml
# .github/workflows/schemap.yml
name: schemap

on:
  pull_request:
    paths: [".schemap/**"]

permissions:
  contents: read
  pull-requests: write

jobs:
  maps:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: schemap-ai/action@v1
```

`@v1` follows the latest 1.x release; pin `@v1.0.0` for an exact version.

## Inputs

| input           | default                             | meaning                                                                                                             |
| --------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `paths`         | `.schemap/**/map.json`              | glob of the map files to check                                                                                      |
| `fail-on-error` | `true`                              | fail the check when a changed map has validation errors                                                             |
| `comment`       | `true`                              | post or update the pull request comment                                                                             |
| `preview`       | `artifact`                          | `artifact`: the interactive maps as a download; `pages`: published to GitHub Pages so the link opens in the browser |
| `pages-url`     | `https://<owner>.github.io/<repo>/` | base URL of your Pages site, if it is different                                                                     |
| `token`         | `github.token`                      | token used to comment; needs `pull-requests: write`                                                                 |

Outputs: `maps` (number of changed maps) and `errors` (how many of them have errors).

Full documentation, browser previews included: [GitHub Actions](https://schemap.marlonmartin.com/docs/integrations/github-actions/).

The schemap CLI is bundled in `bin/schemap.mjs`; the action needs nothing but Node 22, which it sets up.
