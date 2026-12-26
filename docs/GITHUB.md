# Publishing EffBandLab on GitHub

The main [EffBandLab repository](https://github.com/judewashere/EffBandLab) contains the complete source, build scripts and verification tools for [effbandlab.lol](https://effbandlab.lol). The studio’s **Open source** link opens this repository. The adjacent **Buy me a coffee** link opens the project’s [support page](https://buymeacoffee.com/judealxnder). The studio works offline without either service.

## Inspect the repository

Use the clean source repository. A local release build can contain large exports and private working files outside Git. Keep these out of the initial commit and every subsequent commit.

```sh
git status --short
git log --oneline --all
git remote -v
python3 scripts/check-source.py --git
```

The check compares the Git index and file modes with the source package. It checks the pinned encoder files, archive hashes and notices. It cannot establish ownership, examine past commits or guarantee that all sensitive information was found. Review any changes with `git diff` and `git diff --cached`. Check names and email addresses in commit metadata. Review [the license](../LICENSE), [third-party notes](../THIRD_PARTY.md) and [the demo credits](../README.md#hear-the-vocal-demo) before making a public copy.

## Publish your own copy

If this checkout already has a commit on `main` and no remote, sign into [GitHub CLI](https://cli.github.com/) with the intended account. The last command **creates a public repository and uploads the current branch**. Replace `EffBandLab` with `organization/EffBandLab` to publish under an organization you manage.

```sh
gh auth status
gh repo create EffBandLab --public --source=. --remote=origin --push
```

Use `gh auth login` first if necessary. For an existing **empty** GitHub repository, use its **Code** menu to copy the remote URL and run `git remote add origin URL` followed by `git push -u origin main`. If a repository already has work in it, inspect its history before integrating the studio. See [GitHub’s repository creation manual](https://cli.github.com/manual/gh_repo_create).

For a downloaded source ZIP, extract it to a new folder, initialize a repository with `git init -b main`, review the files, stage the extracted source and run the index check before making the first commit. A ZIP has no Git history.

## Prepare a release

1. Build and verify the packages using [distribution instructions](DISTRIBUTION.md#rebuild-on-macos). Run `python3 scripts/verify-release.py` on the finished files. Check `git status` again.
2. Create a tag on the exact published commit. In GitHub, open **Releases → Draft a new release**, choose the tag and describe the changes and tested environments. Confirm that the source archives and build assets come from that commit.
3. For a source release, attach `EffBandLab-Source.zip` and `EffBandLab-Codec-Source.zip` from `dist/`. The repository also contains the two complete, hash-pinned encoder source archives.
4. For browser downloads, attach `EffBandLab-Web.zip` and `EffBandLab.html` with those sources. Keep `LICENSE` and `THIRD_PARTY.md` available alongside the binaries. For the full, verified release set include the matching `SHA256SUMS`. A subset needs a manifest covering the files actually published.
5. The local Mac build uses an ad-hoc signature. Use your own Developer ID signing and notarization process for public Mac distribution. The iOS project requires an appropriate signing team. Keep certificates and provisioning profiles private.
6. Review the draft, including file names, checksums and the links to corresponding source, before publishing. GitHub also supports [draft releases from the CLI](https://cli.github.com/manual/gh_release_create).

## Optional GitHub Pages site

From the project root, build a new deployment directory. Choose an unused path each time.

```sh
python3 scripts/build-web.py
python3 scripts/stage-site.py --static dist/pages
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/pages
```

Open [the preview](http://127.0.0.1:8000/). The output contains a relative-scope web app, the service worker, `.nojekyll` and a separate codec source download. Serve **only the contents of that output directory** from a dedicated publishing branch or static host. Select that branch and its root in **Settings → Pages**. [GitHub’s Pages instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) cover the available options.

Check recording permission over HTTPS and open a test mix. After deployment, check the nested URL, reload it and verify an export. A new origin has separate browser storage. Export any presets you want to transfer.
