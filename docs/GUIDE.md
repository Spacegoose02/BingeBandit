# BingeBandit user guide

This guide walks through BingeBandit from a fresh install to a server the whole household uses: adding your media, watching it, setting up Live TV, giving everyone their own profile, keeping kids to what you've approved, and putting the apps on your TVs.

> The screenshots use made-up sample titles with generated artwork, so your server will look the same but with your own posters. The Sports screenshots show real leagues and teams with made-up scores.

**Contents**

1. [Install](#1-install)
2. [First run](#2-first-run)
3. [Add your libraries](#3-add-your-libraries)
4. [Find something to watch](#4-find-something-to-watch)
5. [Watch](#5-watch)
6. [Collections and poster overlays](#6-collections-and-poster-overlays)
7. [Live TV and recordings](#7-live-tv-and-recordings)
8. [People: users, profiles and PINs](#8-people-users-profiles-and-pins)
9. [Kid mode](#9-kid-mode)
10. [TVs, phones and other devices](#10-tvs-phones-and-other-devices)
11. [Running the server](#11-running-the-server)
12. [Moving from Plex](#12-moving-from-plex)
13. [Troubleshooting](#13-troubleshooting)

---

## 1. Install

BingeBandit is a single program with the web app built in. Pick whichever fits your setup:

| Where | How |
|---|---|
| **Unraid** | Use the template. [docs/UNRAID.md](UNRAID.md) covers the paths, GPU transcoding and the apps step by step. |
| **Docker** | `docker compose up -d` with the [docker-compose.yml](../docker-compose.yml) in this repo. Mount your media at `/media` and your appdata at `/config`. The image is `ghcr.io/spacegoose02/bingebandit`. |
| **Windows, Linux, macOS** | Download the binary for your system from the [latest release](https://github.com/Spacegoose02/BingeBandit/releases/latest) and run it. FFmpeg needs to be on your PATH. |

Then open `http://<server-ip>:8484` in a browser. Keep port 8484: the TV and phone apps look for servers on it.

## 2. First run

The first visit asks you to create the admin account. If you're moving from another BingeBandit server, choose **Restore a backup** instead and upload the backup file.

<p align="center"><img src="screenshots/setup.webp" alt="Creating the admin account" width="720"></p>

Next, give BingeBandit a TMDB key so it can fetch posters, descriptions, cast and trailers:

1. Get a free API key at [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api).
2. Go to **Server → Settings → Metadata** and paste it into **TMDB API key or read access token**.

The same section has optional keys for TheTVDB (for shows that use aired, DVD or absolute episode order) and MDBList (for list-based collections and ratings).

## 3. Add your libraries

Go to **Server → Libraries → Add library**. Choose **Movies**, **TV Shows**, **Music**, **Audiobooks** or **Photos**, give it a name, and pick one or more folders. You can add as many libraries as you like, for example separate ones for kids' movies or anime.

![Libraries page](screenshots/admin-libraries.webp)

BingeBandit matches files by their names. It understands most common layouts, but these work best:

```
Movies/Movie Title (2024)/Movie Title (2024).mkv
TV Shows/Show Name (2023)/Season 01/Show Name - S01E01.mkv
```

Scene-style names, `1x02` and `{tmdb-12345}` hints in a folder name also work. If something matches the wrong title, open it and use **Fix match** (the magnifying glass button).

Other options when adding a library:

- **Detect intros and end credits** powers the **Skip Intro** and **Skip Credits** buttons.
- **Collections on the Library tab** decides whether a collection shows as its own poster, its movies show separately, or both.

### YouTube channels

Point a **TV Shows** library at the YouTube folder [Cinemask](https://github.com/Spacegoose02/cinemask) downloads into, and each channel becomes a show. No TMDB key is needed: everything comes from the files Cinemask saves next to the videos.

```
YouTube/Channel/tvshow.nfo                                   name and description
YouTube/Channel/poster.jpg                                   the channel's picture
YouTube/Channel/Season 2024/Channel - 2024-05-03 - Title [videoId].mkv
YouTube/Channel/Season 2024/… [videoId].nfo / .jpg           title, description, date, length / thumbnail
```

- Seasons are upload years. Episodes are numbered 1, 2, 3… by upload date within each year, oldest first, so two videos from the same day stay separate. A video downloaded later from earlier in the year moves the ones after it along.
- The channel's background is its newest video's thumbnail (or a `fanart.jpg` in its folder).
- A folder counts as a channel when its `tvshow.nfo` has a YouTube id (`<uniqueid type="youtube">`), which is how Cinemask writes it. Other shows in the same library are matched on TMDB as usual.
- To see newest videos first, open the channel, **Edit → Advanced**, and set **Episode order** to **Newest first**.

### Music, audiobooks and photos

These open in the web app and the Windows app (the TV and Roku apps don't show them yet). Nothing is looked up online: details come from the files' own tags, with the folders as a fallback.

```
Music/Artist/Album (Year)/01 - Song.flac        (CD1/, CD2/ folders become discs)
Audiobooks/Author/Book Title/01 - Part One.mp3  (or Audiobooks/Book Title.m4b)
Photos/Beach Trip 2024/IMG_0001.jpg             (each folder is an album)
```

- **Music** lists albums, or artists with the **Artists** button. A `cover.jpg` (or `folder.jpg`) in the album folder is its artwork, else the picture inside the songs. Songs play in a bar along the bottom of the page that keeps going while you browse, with a queue, shuffle and your keyboard's media keys. Files the browser can't play (Apple Lossless in Chrome, WMA, APE) are converted as they play.
- **Audiobooks** remember where you stopped in each book: **Resume** carries on, and books you're partway through are on Home under **Continue Listening**. The player has 30-second skips and playback speed.
- **Photos** shows each album as a grid; click a photo for the full-screen viewer (arrow keys to move, space for a slideshow). JPEG, PNG, GIF, WebP and AVIF are shown; HEIC and RAW files are skipped.

New and changed files are picked up automatically while BingeBandit is running, and a full rescan runs every few hours (see [Scheduled tasks](#scheduled-tasks-and-backups)).

## 4. Find something to watch

### Home

Home opens with a spotlight of recent titles, then **Continue Watching** (including the next episode of shows you're partway through; the x on a card or **Remove from Continue Watching** in its ⋮ menu, **Remove from Continue Watching** when you hold OK on it in the TV app, or ✱ on it on Roku, takes it off until you play it again; the same works on a library's own Continue Watching row and its See all), and rows from each of your pinned libraries.

![Home](screenshots/home.webp)

When you finish or thumbs-up something, Home adds **Because you watched…** and **Because you liked…** rows of titles like it from your own libraries (TMDB's recommendations for it, then titles of the same genres). To hide them for yourself (each profile chooses for itself), choose **Hide** next to one of these rows, or untick them under **Account → Playback**; in the TV and Roku apps it is under **Settings**. Admins can turn them off for everyone under Settings. The spotlight plays a title's trailer silently after a few seconds (the speaker button turns the sound on); turn that off under **Account → Playback**, and it stays off when your device asks for reduced motion.

Libraries you pin sit in the sidebar and fill your Home. Use **Edit** next to **Pinned** to choose which ones and their order. Unpinned libraries stay under **More**.

### Libraries

Each library opens on **Recommended**, with tabs for the whole **Library** and its **Collections**. Admins can use **Manage recommendations** to pick which rows appear here and on Home.

The **Library** tab can be filtered by genre, decade, rating (6+, 7+ or 8+) and **Unwatched** (movies you haven't seen, shows with episodes left). On the Android TV app the filters are chips above the grid; on Roku press `*`.

![A movie library](screenshots/library.webp)

**Manage recommendations** (admins) lists the library's rows with three ticks each: **Library Recommended** (this library's front page), **Home** (everyone's Home) and **Friends' Home** (Home for people outside your household). Drag a row to change the order. Collections join the list once they're turned on: add one with **Add a collection…** at the bottom, or tick **Visible on** on the collection's own page. **Reset customization** goes back to the defaults.

![Manage recommendations](screenshots/home-rows.webp)

### Movie and show pages

A title's page shows its details, ratings, cast (pick someone to see everything else of theirs in your libraries), the file's quality and audio and subtitle tracks, plus buttons to play or resume, mark watched, add to your watchlist or a playlist, and (for admins) edit details and artwork. The thumbs rate it for you (down, up, or two thumbs up for a favourite): a thumbs down leaves it out of your recommendations and the spotlight, and a thumbs up gives you a **Because you liked** row. **More like this** at the bottom lists similar titles you have. **Not interested** on a poster's menu is the same as a thumbs down.

![A movie page](screenshots/movie.webp)

Picking someone in **Cast & Crew** opens their page: a photo and short biography (from TMDB), **In your libraries** with everything of theirs on the server, and their full **Filmography** split into movies, shows, behind the camera and **Not here**, where you can request what's missing.

![A person's page](screenshots/person.webp)

Shows list their seasons, and each season lists its episodes with a ✓ on the ones you've seen.

| Show | Season |
|---|---|
| ![A show page](screenshots/show.webp) | ![A season page](screenshots/season.webp) |

### Search, watchlist and playlists

- **Search** looks across every library you can see.
- **Watchlist** keeps titles you want to get to. Movies leave it once you finish them.
- **Playlists** are your own lists, and can be shared with others on the server.
- **Smart playlists** fill themselves from words you choose. See [Smart playlists](#smart-playlists) below.
- **Requests** is where you ask for a movie or show the server doesn't have. See [Requests and problem reports](#requests-and-problem-reports) below.
- **Discover** shows new trailers and videos from YouTube playlists and channels an admin picks. On the TV and phone app they play in the app's own player (the server reads them with yt-dlp, which the Docker image includes); if a video won't play that way, the app offers to open it in YouTube. Movie and show pages have a **Trailer** button the same way: a movie's own trailer file plays first, otherwise the trailer TMDB lists, on the web and in the TV, phone and Roku apps.

### Smart playlists

Under **Playlists**, **New smart playlist** asks for words (Christmas, santa, xmas… or one click on **Christmas**, **Halloween**, **Thanksgiving** or **Valentine's Day** for that holiday's usual words), words to leave out, and the libraries to look in (just Kids TV Shows, or several together). End a word with `*` to match anything starting with it (`christmas*` finds Christmastime).

It looks through episode titles, plots and show names, and movie titles, plots and TMDB keywords, and lists every match with the word that found it, so you can untick the misses before you save.

![Building a smart playlist](screenshots/smart-builder.webp)

The playlist then keeps itself up to date: new matching episodes join after each library scan, titles you untick or remove stay out, and titles you add with the + button stay in. **Edit words** on the playlist's page opens the same editor again. Pick a smart playlist as the content of a [custom channel](#7-live-tv-and-recordings) for a holiday channel that runs all season.

![A smart playlist](screenshots/smart-playlist.webp)

### Requests and problem reports

**Requests** is where you ask for a movie or show the server doesn't have (Overseerr-style, but built in). It needs a TMDB key.

**Discover** shows rows of titles like the ones you finished lately, what's trending and what's coming soon, leaving out what's already here, or you can search TMDB. Each poster shows where it stands: a **Request** button, **Waiting for approval**, **Searching**, or **Downloading** with a progress bar.

![Discover on the Requests page](screenshots/requests-discover.webp)

Pick a title to ask for it. For a show, tick the seasons you want (the missing ones are ticked for you, and a partly downloaded season can ask for just its missing episodes); when an admin allows it, ask for the 4K copy too, and add a note for the admin. With more than one movie (or show) library you can see, **Add to** picks which one it lands in (Movies, Kids Movies, Christmas); it starts on the library you were browsing, the one a show is already in, or your biggest. The first pick stands when others add their names. If someone already asked, **Me too** adds your name, which moves it up the list.

![Requesting seasons of a show](screenshots/requests-season.webp)

**Your requests** show where each one is: waiting for approval, searching, downloading with a progress bar and ETA, or ready (you get a notification that opens it).

![Your requests](screenshots/requests-mine.webp)

You can also request from other places: a show's page lists the seasons that aren't here yet, movie and show pages have a **Like this, not here yet** row, a person's page shows their other work, a collection shows its missing titles, and finishing the last episode here of a show with a newer season offers that season. With Trakt connected, **Request what I add to my Trakt watchlist** does it for you.

**Theater copies:** a movie whose only file is a cam, telesync or telecine (the file or folder name says CAM, HDCAM, TS, HDTS, TELESYNC, TC, TELECINE or PDVD after the year, as Cinemask and Radarr name them) is marked **Theater copy** on its poster and page, in every app, so nobody presses play expecting a proper copy. The mark goes away by itself when a proper release replaces it; with both on disk, the proper one plays first. Cinemask Upgrades lists theater copies as worth upgrading.

**Problem reports:** something wrong with a movie or episode (picture, sound, subtitles, the wrong file, or it won't play)? Use **Report a problem** on its page or in the player's options, and on the web tick **the whole of season N** when it's every episode; you'll hear when it's fixed. **Your reports** on the Requests page lists them. When the server can't read a file at all, it reports that by itself. With Cinemask Upgrades, reports go to Cinemask, which replaces the bad copies (by itself, with its automatic fixes on) and shows them as **Fixing…** until the new file is in.

**For admins**, the same page has more tabs:

- **All requests:** approve or decline, sorted newest or **Most wanted**. Approved requests go to Sonarr and Radarr through the Sonarr & Radarr plugin, or to [Cinemask](https://github.com/Spacegoose02/cinemask) through Cinemask Upgrades.
- **Problems:** mark a report fixed, or **New copy**, which has Sonarr/Radarr or Cinemask replace the file.
- **People & limits:** approve someone's requests at once, or limit them per week for movies and shows.
- **Never watched:** requested titles none of the people who asked has played.

| All requests | People & limits |
|---|---|
| ![Admin view of requests](screenshots/requests-admin.webp) | ![People and limits](screenshots/requests-people.webp) |

**Settings → Library** turns requests off for everyone, lets kid profiles request (a grown-up in their household says yes first), allows 4K requests, and sets weekly limits for everyone and the Never watched days.

On the TV app, Search lists titles the server doesn't have under its results (press one to request it, or to add your name; with more than one library to pick from it asks which), show pages offer the missing seasons (with **Add to** when there's a choice), and the player's options can report a problem. Roku's Search (with the same library menu) and player do the same.

### Sports

**Sports** shows a day of games from the leagues you follow, with live scores, how each game stands and the Live TV channel it's on. It reads scores from ESPN (or your own CFB Tracker, see [Settings](#settings)).

The page has three tabs:

- **Scores:** pick a day (a few days back to a week ahead), filter by sport or **With a channel**, and scroll the rows: **Live now**, **Your teams**, then a row per league. The game you point at sits up top with its line score and leaders.
- **My teams:** follow teams by league. Their games get their own row, and you can get an alert when one starts and when it ends.
- **Channels:** your sports channels from Live TV.

![The Sports page](screenshots/sports-scores.webp)

Picking a game opens its box score, stats, leaders and standings, with **Follow**, **Watch** (opens the channel it's on) and **Show the score**.

![A game's details](screenshots/sports-game.webp)

The gear has **spoiler-free** (scores stay hidden until you ask), the score bug, your teams, and **Sports rows**, where each profile turns leagues on or off and puts them in its own order. The TV app's Sports Hub has the same gear.

![Sports rows](screenshots/sports-rows.webp)

**Multi-View** plays up to four Live TV channels at once, with the sound on the one you pick. Start it from **+ Multi-View** on a game or the **Multi-View** button. Pick 1 to 4 screens, use **Next game of my teams**, and save layouts to come back to. It's on the web, in the Windows app and on Android TV (not on Roku, which plays one video at a time).

![Multi-View](screenshots/windows-multiview.webp)

For games to land on your own local station, set up **Server → Live TV → Networks** (see [Live TV](#7-live-tv-and-recordings)). Admins can take leagues out of Sports for everyone under **Server → Settings → Sports data**.

## 5. Watch

The web player plays a file directly when your browser can, and otherwise converts it on the fly. While watching you can:

- switch quality, audio track and subtitles,
- see a thumbnail of where you'll land while dragging or scrubbing the progress bar (made by the "Make scrub previews" task, or in the background the first time a file plays),
- move subtitles earlier or later in half-second steps when they're out of sync (Options → Subtitle timing, or G and H on a keyboard),
- move the sound earlier or later in tenth-of-a-second steps when it's out of step with the picture (Options → Audio timing on the web and TV app, or − and + on a keyboard; in the Windows app it's mpv's own Ctrl+− and Ctrl++). The server does the shifting, so a file that was playing directly starts converting (the picture is usually copied as is, so it costs little) and the timing lasts until you leave the player,
- find subtitles online with **Find subtitles online** in Options, once an admin has added an OpenSubtitles API key under Settings → Scrub previews and subtitles; the one you pick is saved beside the video for everyone,
- jump between chapters when the file has them: the marks on the progress bar, the **Chapters** button (Options → Chapters on the TV and Roku), or `[` and `]` (Page Up and Page Down) on a keyboard,
- skip intros, recaps ("Previously on…"), credits and, in DVR recordings, ad breaks. Each has a button (OK presses it on a TV) or happens by itself, as you choose under **Account → Playback**. Recaps are found by comparing a season's episodes; ad breaks by Comskip when it's installed on the server, otherwise by the black frames and silence around them,
- set a **sleep timer** (Options → Sleep timer): pause after 15 to 90 minutes, or at the end of the episode instead of starting the next one,
- (admins) **make subtitles from the sound** for a file that has none, in Find subtitles online: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on the server listens to it and writes them, in the language spoken or in English. It takes a few minutes and needs whisper.cpp installed on the server (see Settings → Scrub previews and subtitles),
- carry on to the next episode automatically,
- start **Watch Together** to watch in sync with someone else on the server (see below).

Your position is saved as you go, so you can stop on one device and resume on another.

### Watch Together

Watch Together keeps everyone in a party on the same moment. In the web player, the people button (Watch together in the player's options on the TV and Roku apps) starts a party, invites people, copies a link to send to anyone else on the server, and leaves. Invitations pop up on the other person's TV, phone or browser (and as a [push notification](#browsers-and-phones) when they're on), with **Join** and **Not now**.

Anyone in the party can play, pause and skip, and everyone else follows, with a message saying who did what ("Sam paused"). Someone who drifts more than a few seconds off jumps back in step. It works across the web, the Android TV app, Roku and the Windows app, so one person can watch on a TV and another in a browser.

<p align="center"><img src="screenshots/roku-together-invite.webp" alt="A Watch Together invitation on a Roku" width="720"></p>

Your playback defaults (audio and subtitle language, when to show subtitles, subtitle size) are on your **Account** page under **Playback**.

## 6. Collections and poster overlays

A collection groups titles, such as a film series. BingeBandit creates collections from TMDB automatically, and admins can make their own from a library's **Collections** tab or from a title's **Edit → Tags**.

![A collection](screenshots/collection.webp)

A collection can also fill itself:

- **Smart rules** pick titles by genre, studio or network, year range, or label.
- **Lists** follow TMDB, Trakt, IMDb or MDBList lists and charts, and update when the list changes.

An admin's **Edit → Sort titles by** sets the order everyone sees. Anyone can view a collection in another order without changing that: **Sort** on the collection's page in the web app (and Windows TV mode), **Sort** above the titles on Android TV, and the **\*** button on Roku. The web app remembers the pick for that collection on that device, Android TV keeps it until the app closes, and Roku keeps it while the collection is open.

**Server → Overlays** adds Kometa-style badges to posters, such as 4K, Dolby Vision, HDR, Atmos and ratings, or your own images. Your original artwork is never changed, and turning overlays off brings the plain posters straight back. This page also sets up the default collections.

![Overlays and collections](screenshots/admin-overlays.webp)

## 7. Live TV and recordings

BingeBandit can replace Dispatcharr or an HDHomeRun setup. It reads your IPTV provider's M3U playlist and XMLTV guide, builds channels from them, and shows a guide like a cable box.

![The Live TV guide](screenshots/live-guide.webp)

### Setting it up

1. Go to **Server → Live TV → Sources** and add your **M3U** playlist and your **XMLTV** guide. Set **Max streams** to your provider's connection limit.
2. Go to the **Channels** tab, choose **Add channels**, and pick the streams you want. Each channel can have backup streams; if one fails, BingeBandit switches to the next.
3. Use **Edit** on a channel to change its number, name, logo or guide data. The editor previews the next few hours of the guide so you can check the match.

![Live TV channels](screenshots/admin-live.webp)

**An antenna or cable tuner (HDHomeRun):** add a playlist source with the address `hdhomerun://192.168.1.50` (the tuner's IP; **Find HDHomeRun tuners** on the source form looks for them). Its channels come in by number, with the tuner count as the stream limit. For the guide, add a guide source with the same address for SiliconDust's free guide, or `schedulesdirect://username:password` for two weeks of [Schedules Direct](https://www.schedulesdirect.org) (paid; add your lineups on their site first). Antenna channels are matched to either guide by number.

Already using Dispatcharr? **Import from Dispatcharr** on the Live TV page brings over its provider accounts, guides and channels in one go.

Other things on the Live TV page:

- **New custom channel** builds a 24/7 channel from your own movies and shows, like ErsatzTV.
- **Logos** holds channel logos and can match them to channels automatically.
- **Kids** picks which channels kid profiles can watch (see [Kid mode](#9-kid-mode)).
- **Networks** ties TV networks to your channels (CBS → your local CBS station, NBC → your NBC), so the Sports page, the score bug and game alerts send each game to your own station rather than another city's. Networks you haven't listed are still found by the guide's titles. Stat Scraps (CFB Tracker) uses the same list for its **Watch on BingeBandit** links, which open the game's channel here.
- **Activity** shows who's watching and how each stream is doing.

![Live TV networks](screenshots/admin-networks.webp)
- **Use these channels in other apps** gives you M3U and XMLTV addresses for other players, and a tuner address for Plex's Live TV.

### Recording

Pick a programme in the guide and choose **Record** or **Record series**. Finished recordings are looked through for ad breaks every hour, so the player can offer **Skip ad** (turn this off under the DVR settings). Upcoming, series and finished recordings are on the **Recordings** page. Recording settings, including where files go, are under **Server → Settings → Live TV recording (DVR)**.

## 8. People: users, profiles and PINs

There are two ways to give someone their own space. Both keep a separate Continue Watching, history, watchlist and settings.

| | Use it for | Where |
|---|---|---|
| **Profile** | People in your home who share your sign-in | **Account → Profiles → Add profile** |
| **User** | People who sign in on their own, often in another home | **Server → Users → Add user** |

When an account has profiles, BingeBandit asks **Who's watching?** when it opens. A profile can have a 4 to 8 digit PIN to keep it private. The PIN for the main profile is your **settings passcode**, which also locks the admin and account pages.

<p align="center"><img src="screenshots/who.webp" alt="Who's watching?" width="720"></p>

On **Server → Users** an admin can, for each person:

- limit which libraries they see,
- turn Live TV on or off,
- turn on kid mode,
- add their email so single sign-on (for example Google or Authentik) links to them automatically,
- link a separate account under another one as a profile.

![Users](screenshots/admin-users.webp)

Signing in can also use passkeys, two-step codes, or single sign-on set up under **Server → Settings → Single sign-on**.

## 9. Kid mode

Kid mode is for profiles or users who should only see what a grown-up picked. Turn it on with the **Kid** option on the profile (on your **Account** page) or with the **Kid** button on **Server → Users**.

A kid sees:

- only the libraries you allow them,
- **Approved Movies** and **Approved Shows**: titles you've approved for them,
- only the Live TV channels approved for kids.

| Kid profile Home | Approved Movies |
|---|---|
| ![A kid profile's Home](screenshots/kids-home.webp) | ![Approved Movies](screenshots/kids-movies.webp) |

To approve something, open a movie or show and press the smiley **Approve for kids** button, then tick the kids it's for. On a collection's page, **Approve for kids** approves everything in it, including titles added to it later. Kids' channels are picked under **Server → Live TV → Kids**.

**Screen time:** on a profile (your **Account** page) or under **Server → Users → Screen time**, give someone minutes a day for weekdays and weekends, and a bedtime. Movies, shows, music and Live TV count while they play. When the time's up, or at bedtime, nothing new starts and whatever is playing stops with a message; **Start today over** gives more time. Times are the server's clock.

A good setup is a **Kids Movies** and **Kids Shows** library that only the kid profiles can see, plus approvals for anything else you're happy with.

## 10. TVs, phones and other devices

### Browsers and phones

The web app works on phones and tablets too, with tabs along the bottom.

<p align="center"><img src="screenshots/mobile-home.webp" alt="BingeBandit on a phone" width="300"></p>

**Install it as an app** to get an icon on the home screen and a full-screen window without the browser's address bar. On Android, open BingeBandit in Chrome and press **Install app** under **Account → Install the app** (or use Chrome's ⋮ menu → Install app). On an iPhone or iPad, open it in Safari and use Share → **Add to Home Screen**; the installed app keeps its own sign-in, so you sign in once more there. Phones only install from an `https://` address, so use BingeBandit's public address rather than `http://192.168…`. Updates arrive on their own: the installed app always loads from your server.

**Push notifications** bring your notifications to your phone or computer when BingeBandit is closed: a request that's ready, your team's game starting, an invitation to watch together, and anything else under the bell. Turn them on under **Account → Push notifications** in each browser you want them in, pick what each device gets, and press **Send a test**. Browsers only allow this on an `https://` address, so open BingeBandit through its public address (a reverse proxy with a certificate) rather than `http://192.168…`. On an iPhone or iPad, add BingeBandit to the Home Screen first (Share → Add to Home Screen) and turn them on from there. Signing out of a browser turns its notifications off. The Windows, TV and Roku apps don't get push notifications; their alerts still show while they're open.

<p align="center"><img src="screenshots/push.webp" alt="Push notifications on the Account page" width="560"></p>

### Android TV, Google TV, Fire TV and Android phones

The BingeBandit app runs on Android TV, Google TV, Fire TV and Android phones. On a TV, install the free **Downloader** app and enter your server's address followed by `/tv` (for example `192.168.1.10:8484/tv`): that installs the app already pointed at your server. The APK is also on the [latest release](https://github.com/Spacegoose02/BingeBandit/releases/latest) as `BingeBandit-TV-<version>.apk`. The app updates itself after that. To set up someone else's TV, see [TV-SETUP.md](TV-SETUP.md), which includes a printable sheet you can send them. See [apps/tv/README.md](../apps/tv/README.md) for what it can do. On Google TV and Android TV, what you're partway through also shows in the TV's own **Continue watching** row (Play Next), and picking it there opens the player where you left off. Music libraries are in the app too: albums and artists, with Now Playing, and music keeps playing while you browse (the remote's Play/Pause key pauses it).

#### Downloads on phones

On a phone or tablet, a movie, an episode or a whole season can be saved to watch with no connection: open it and tap **Download**, then pick a quality. **Original** saves the file as it is (offered when the phone can play it); 1080p, 720p and 480p are smaller copies the server converts first, with the subtitles saved alongside. The **Downloads** tab shows progress, pauses and resumes, and plays what's saved; it also opens from Home when the server can't be reached. Downloads go over Wi-Fi only unless you change that there, and stop at a storage limit you set (20 GB to start). What you watch offline is sent to the server once it can be reached again. Under **Next episodes**, the app can keep one, three or five episodes ahead of the show you're watching downloaded by itself, and **Delete watched episodes** makes room for them.

Downloads follow the **Let users download files** setting in Admin → Settings (admins can always download). A download is deleted from the phone when the server stops allowing downloads, when the profile can no longer see the title (a library taken away, a kid approval removed), or when you sign out on that phone. Converted copies take the server's CPU (or GPU, with hardware encoding) while they're made, one at a time, and are kept in the server's cache for a week.

### Playing on a TV (Chromecast, Google TV and DLNA)

On a movie or episode, the cast button (web) or **Play on a TV** (Android phones) lists the Chromecasts, Google TVs and DLNA smart TVs on your network. Pick one and the server sends the video straight to the TV; the browser or phone becomes the remote (pause, skip, seek, and the TV's volume for Chromecasts), and the bar at the bottom of the web app shows what's playing on TVs. You can also send something already playing in the web or phone player to a TV from where you are. Watching on a TV this way saves your place and history like any other player.

The server does the casting, not your browser, so it works over plain `http://` and on any phone. It needs to be on the same network as the TV. In Docker, use host networking (`network_mode: host`, or Network Type **Host** on Unraid) so it can find TVs; otherwise list the TVs' IP addresses under **Admin → Settings → Casting** and set the address TVs reach the server at (for example `http://192.168.1.10:8484`). MP4 files with H.264 play on the TV as they are; anything else is converted as it plays. Subtitles aren't sent to the TV yet.

### Samsung, LG and Apple TV

Samsung and LG TVs get a small app that opens your server's web app in TV mode, driven by the remote; it's installed with the TV in developer mode for now (see [apps/smarttv/README.md](../apps/smarttv/README.md)). Opening your server's address in the TV's own browser works much the same. An Apple TV app is being built and isn't available yet.

### Roku

There's an early Roku channel that has to be sideloaded with the Roku in developer mode. It has Home, libraries, Live TV, the Sports Hub, Watch Together and requests. See [apps/roku/README.md](../apps/roku/README.md).

| Sports Hub | Settings |
|---|---|
| ![The Roku Sports Hub](screenshots/roku-sports.webp) | ![Roku settings](screenshots/roku-settings.webp) |

### Windows

The Windows app is for a living-room PC. It shows your server in TV mode (arrows, OK and Back, like a TV remote) and plays every file in mpv, so HEVC, AV1, HDR, DTS and TrueHD play as they are with no converting. On first start it finds servers on the PC and the home network, or takes an address. It has Live TV, Watch Together and Multi-View, and updates itself. Get it from the [latest release](https://github.com/Spacegoose02/BingeBandit/releases/latest); see [apps/desktop/README.md](../apps/desktop/README.md) for the keys.

| Choosing a server | TV mode |
|---|---|
| ![Windows app setup](screenshots/windows-setup.webp) | ![Windows app in TV mode](screenshots/windows-tv-mode.webp) |

### Signing in a TV

TVs never need a password typed on the remote. The app finds your server on the home network (or you type its address) and shows a code. On your phone, go to **Link a device** (`/link` on your server), enter the code and pick which account and profile the TV should use.

![Link a device](screenshots/link.webp)

To set up a TV in someone else's home, follow [docs/TV-SETUP.md](TV-SETUP.md). It covers making your server reachable from outside, installing the app, and linking it.

### When the internet is down

BingeBandit keeps working on your home network without the internet. Signing in with a password, PIN or TV code, browsing, and playing your own files only need the server.

- **Apps switch addresses on their own.** The Android, Fire TV and Roku apps remember both your server's home address (like `192.168.1.10:8484`) and its public URL, and use whichever answers. A TV linked with your public URL finds the server on the home network when the internet is out, and a phone linked at home uses the public URL on the road. A TV linked with the public URL looks for the home address once a day while it's on Wi-Fi or Ethernet.
- **Make your public URL work at home too (optional).** If you open BingeBandit in a browser at `https://tv.example.com`, that name needs the internet to look up. Add a local DNS entry for it in your router or Pi-hole (for example `tv.example.com → 192.168.1.10`, the machine running your reverse proxy) so the same address keeps working at home. Browsers can always use `http://<server-ip>:8484` directly.
- **Artwork is saved ahead of time.** The **Cache artwork** task downloads posters, backgrounds and logos after each library scan, so they show without the internet.
- **What needs the internet:** single sign-on (Google and other OIDC providers), passkeys made on your public address (they belong to that name, and browsers only allow passkeys on `https` or `localhost`), metadata for newly added files, ratings, Trakt, Discover, sports scores, Live TV channels from internet providers, and the plugin catalogue and app updates. Keep a password (or a PIN profile) for at least one account so someone can always sign in at home.

## 11. Running the server

### Dashboard

**Server → Dashboard** shows library totals and **Now Playing**: who's watching what, on which device, from home or away, and whether it's playing directly or being converted.

![Dashboard](screenshots/admin-dashboard.webp)

### Statistics

**Server → Statistics** charts plays per day and shows top movies, shows and viewers, plus a full watch history.

![Statistics](screenshots/statistics.webp)

### Settings

The main sections under **Server → Settings**:

- **Transcoding:** hardware encoding (NVIDIA NVENC, Intel Quick Sync, VAAPI, AMD AMF, VideoToolbox), HDR to SDR tone mapping, and the transcode folder.
- **Network:** your public URL, trusted reverse proxies, and extra networks that count as home. Here you can also limit streaming away from home: how many streams each account (with its profiles, live TV included) may watch at once from outside, and a quality limit that converts bigger videos down for those viewers. Admin accounts have no stream limit, and live TV isn't quality-limited. **Remote access without port forwarding** reaches the server from outside with no router changes: a Cloudflare quick tunnel (no account; an `https://…trycloudflare.com` address that changes when the server restarts), a named Cloudflare tunnel on your own domain (paste the tunnel's token from the Cloudflare dashboard), or Tailscale Funnel (on a machine signed in to Tailscale). BingeBandit downloads `cloudflared` itself when it isn't installed. Visitors through a tunnel always count as away from home, and each tunnel's own record of the visitor's address is what wrong-password lockouts go by, so a visitor can't fake one.
- **Metadata:** TMDB, TheTVDB, MDBList and the ratings provider.
- **Sports data:** the address (and key) of a CFB Tracker, if you run one. The Sports pages then read scores, schedules and box scores through it, so ESPN is asked once for both apps. If the tracker doesn't answer, the server reads ESPN directly for a minute and tries the tracker again. The same key lets the tracker (Stat Scraps) ask which of your channels shows a network, so its game pages offer **Watch on BingeBandit** straight to that channel (set `BINGEBANDIT_URL` on the tracker). It uses the channels under **Live TV → Networks** first, then a channel named for the network ("US: ESPN 2 HD" for ESPN2). The tracker only learns channel names and numbers; opening the link still asks for a BingeBandit sign-in. Below it, **Leagues in the Sports section** takes leagues out of Sports for everyone (their rows, scores and team picks); each profile can still turn off or reorder the rest with **Sports rows** in the Sports page's gear (the TV's Sports Hub gear has the same).

  <img src="screenshots/sports-admin.webp" alt="Sports data settings" width="480">
- **Trakt** and **Webhooks:** sync watch history with Trakt, and notify other services (Home Assistant, Discord bots, n8n) when things happen.

### Server health and admin alerts

**Server → Health** shows every folder the server uses (the data folder, each library folder, and the recordings, backup and transcode folders when they're set elsewhere): whether it's online and how much space its drive has left. It also shows whether a newer BingeBandit is out (checked on GitHub once a day, or with **Check now**), tasks that failed the last time they ran, and the alerts sent lately. The Dashboard shows a notice too when a new version is out.

Admins get an alert in their notifications when:

- a new BingeBandit version is out (once per version),
- the database backup fails,
- a library or storage folder goes offline, and when it comes back (an empty library folder counts as offline, since that's what an unmounted drive usually looks like),
- a drive drops below the "nearly full" level (5% free unless you change it),
- a recording fails.

Admins with **push notifications** on (see Browsers and phones) get these on their phone as well. To send them somewhere else too, fill in any of **Discord** (a channel webhook URL), **ntfy** (a topic URL, plus a token for a private server) or **email** (an SMTP server; for Gmail use an app password) under **Server → Settings → Admin alerts**, and press **Send a test alert**. Each kind of alert can be turned off there. Folders are checked every five minutes; a folder that is already offline when the server starts is reported once it has been up for a minute.

### Scheduled tasks and backups

**Server → Tasks** lists background jobs such as library scans, guide refreshes, metadata refreshes and database backups, with how often each runs and a **Run now** button. Backups are kept locally and can also be copied to S3-compatible cloud storage. **Restore a backup** is at the bottom of this page.

If the database file gets damaged, admins see a banner on every page. Run **Optimize database**: it rebuilds damaged indexes, and if a table is damaged it rebuilds the database from every row that still reads and fills the rest from the newest good backup, keeping the damaged file as `damaged-<date>.db` next to it. Restoring a backup also works on a damaged database (the damaged one is kept in the backup folder as `damaged-<date>.db`).

![Scheduled tasks](screenshots/admin-tasks.webp)

### Plugins

**Server → Plugins** installs add-ons from the catalogue, such as Watchlist RSS, Hue Sync (Philips Hue lights follow the screen), Game Lights and Cinemask Upgrades. To write your own, see [docs/PLUGINS.md](PLUGINS.md).

## 12. Moving from Plex

**Server → Import** brings over watch history, watched marks, collections and posters from Plex or Tautulli, and lets you choose whose history goes to which BingeBandit user. Trakt history can be imported from your **Account** page.

![Import](screenshots/admin-import.webp)

## 13. Troubleshooting

- **A title has the wrong poster or name:** open it and use **Fix match**. Renaming the folder to `Title (Year)` also helps.
- **No posters at all:** check the TMDB key under **Server → Settings → Metadata**, then use **Refresh metadata** on the library.
- **Playback stutters:** turn on hardware encoding under **Server → Settings → Transcoding**, or pick a lower quality in the player. Away from home, your upload speed is usually the limit.
- **A TV can't find the server:** make sure the TV is on the same network and port 8484 is open, or choose **Type an address** in the app.
- **Something else:** **Server → Logs** shows what the server is doing. Please open an [issue](https://github.com/Spacegoose02/BingeBandit/issues) with what you see there.

For scripts and your own apps, the HTTP API is described in [docs/API.md](API.md).
