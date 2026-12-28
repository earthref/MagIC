# EarthRef's MagIC Web Application

A [Meteor](https://www.meteor.com) application for the EarthRef.org MagIC Database.

### Creating a Development Environment

Download and install:
- [Visual Studio Code](https://code.visualstudio.com/) - an open-source IDE for Javascript development
- [Meteor](https://www.meteor.com/install) - the full-stack web framework
- [Git Kraken](https://www.gitkraken.com/download) or another Git UI or Git shell  
  - This document refers to whichever Git software you choose simply as **Git** from now on.

Pull the **develop** branch and branch it to a **user/[user name]** branch or a **feature/[feature name]** branch in **Git**.

Check out the new branch in **Git** and make changes in **Visual Studio Code**.

Install the packages in the terminal by typing:

```
meteor npm ci
```

This installs the exact versions listed in `package-lock.json`. Avoid `meteor npm update` for setting up, since it installs newer versions and changes `package.json` and `package-lock.json`. To add a package, use `meteor npm install [package name]`.

On a Mac with Apple Silicon, some packages have to be compiled during the install. If it fails, install the build tools and run `meteor npm ci` again:

```
xcode-select --install
brew install pkg-config cairo pango libpng jpeg giflib librsvg
```

If the error mentions `distutils`, the installed Python is too new for this version of npm. Use Python 3.10:

```
brew install python@3.10
npm_config_python="$(brew --prefix python@3.10)/bin/python3.10" meteor npm ci
```

If **Meteor** later stops with `Cannot find module` and a file name ending in `.node`, rebuild the compiled packages:

```
meteor npm rebuild bcrypt fibers
```

Run the **Meteor** application by typing:

```
meteor
```
The web application will run locally at http://localhost:3000, but access to the **Elasticsearch** server is limited.

### Browser Testing

We use Browser Stack to check for cross-browser compatability:

<a href="http://BrowserStack.com">
  <img width="200" src="./Browserstack-logo.svg"/>
</a>