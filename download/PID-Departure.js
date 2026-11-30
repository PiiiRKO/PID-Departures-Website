// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: teal; icon-glyph: bus;

// PID Timetable Widget v5.19.3
// - Retry temporary GTFS trip lookup failures
// - Reduce expanded-list direction lookup concurrency
// - Add a subtle monochrome Christmas fleet indicator
// - Match live vehicle positions to departures by GTFS trip ID
// - Cache vehicle-position lookups to limit API requests
// - Add circular and rectangular Lock Screen widgets
// - Show up to 2 departures in circular and 3 in rectangular layout
// - Display delay, wheelchair accessibility and air-conditioning indicators
// - Refine rectangular Lock Screen styling with rounded corners and inset spacing
// - Remove the square system backdrop behind the rounded rectangular panel
// - Fix Back navigation throughout stop, direction and route selection menus

///////////////////////
// --- CONFIG ---
///////////////////////

const API_KEY_KEYCHAIN = "PIDDeparture_Golemio_API_Key";

// Must be initialized before the top-level await main() starts.
const USER_SETTINGS_FILENAME = "pid_widget_settings.json";
const GPS_LOCATION_CACHE_FILENAME = "pid_widget_last_location.json";
const GPS_LOCATION_CACHE_MAX_AGE_MINUTES = 30;
const GPS_LOCATION_CACHE_FALLBACK_MAX_AGE_HOURS = 24;
const TRIP_NEXT_STOP_CACHE_FILENAME = "pid_trip_next_stop_cache.json";
const TRIP_NEXT_STOP_CACHE_HOURS = 24;
const CHRISTMAS_VEHICLE_CACHE_FILENAME = "pid_christmas_vehicle_cache.json";
const CHRISTMAS_VEHICLE_CACHE_MINUTES = 4;
const CHRISTMAS_VEHICLE_CACHE_FALLBACK_MINUTES = 10;
const CHRISTMAS_VEHICLE_PAGE_SIZE = 1000;
const CHRISTMAS_VEHICLE_MAX_PAGES = 5;

const CHRISTMAS_VEHICLES = {
  "2272": "tramvaj",
  "1419": "tramvaj",
  "8083": "tramvaj",
  "8308": "tramvaj",
  "8309": "tramvaj",
  "7000": "tramvaj",
  "9170": "tramvaj",
  "9401": "tramvaj",
  "4073": "autobus",
  "6966": "autobus",
  "5572": "tramvaj",
  "407": "trolejbus"
};

let API_KEY = null;
let tripNextStopCache = null;
let ACTIVE_COLORS = null;
let ACTIVE_LANGUAGE = "cs";

const STOP_DATABASE_URL = "https://data.pid.cz/stops/json/stops.json";
const STOP_DATABASE_UPDATE_HOURS = 24;
const STOP_DATABASE_TIMEOUT_SECONDS = 60;

const TILE_FOLDER = "pid_stops_tiles_v570";
const TILE_META_FILENAME = "_meta.json";

const TILE_VERSION = 2;
const TILE_GRID_STEP = 0.05;

const SEARCH_RADIUS_METERS = 250;
const FALLBACK_RADIUS_METERS = 5000;

const MAX_PLATFORM = 5;
const MAX_PREVIEW_ROWS = 12;

const SORT_BY_CLOSEST_STOP_ONLY = false;
const SHOW_NEXT_ARRIVAL_INFO = false;

const WIDGET_VERSION = "5.19.3";
const MAX_DETAIL_ROWS = 30;

const AVERAGE_WALKING_SPEED_MPS = 1.3;
const WALKING_TIME_BUFFER_MINUTES_DEFAULT = 0;
const WALKING_TIME_BUFFER_MINUTES_METRO = 0.5;
const IGNORE_WALKING_TIME_ROUNDING_UNDER_METERS = 50;

const LOCATION_TIMEOUT_SECONDS = 20;
const API_TIMEOUT_SECONDS = 20;
const DEFAULT_REFRESH_MINUTES = 5;

///////////////////////
// --- THEME ---
///////////////////////

const COLORS = {
  background: Color.dynamic(
    new Color("#F2F2F7"),
    new Color("#1C1C1E")
  ),

  textPrimary: Color.dynamic(
    new Color("#000000"),
    new Color("#FFFFFF")
  ),

  textSecondary: Color.dynamic(
    new Color("#3C3C43"),
    new Color("#8E8E93")
  ),

  acBlue: Color.dynamic(
    new Color("#007AFF"),
    new Color("#5AC8FA")
  ),

  wheelchairBlue: Color.dynamic(
    new Color("#007AFF"),
    new Color("#5AC8FA")
  ),

  onTime: new Color("#4CAF50"),
  delayed: new Color("#FF9800"),
  imminent: new Color("#F44336"),

  badgeBus: new Color("#007AFF"),
  badgeTram: new Color("#960606"),
  badgeMetroA: new Color("#00954D"),

  badgeMetroB: Color.dynamic(
    new Color("#E67E00"),
    new Color("#FF9800")
  ),

  badgeMetroC: new Color("#DC041D")
};

///////////////////////
// --- GLOBALS ---
///////////////////////

let localFM = FileManager.local();

let tileFolderPath = localFM.joinPath(
  localFM.documentsDirectory(),
  TILE_FOLDER
);

let tileMetaPath = localFM.joinPath(
  tileFolderPath,
  TILE_META_FILENAME
);

///////////////////////
// --- API KEY / KEYCHAIN ---
// Klíč se ukládá pouze lokálně do šifrovaného Scriptable Keychain.
// Do veřejného repozitáře se nikdy neukládá.
///////////////////////

async function loadGolemioApiKey() {
  // Načtení již uloženého klíče.
  if (Keychain.contains(API_KEY_KEYCHAIN)) {
    const savedKey = Keychain.get(API_KEY_KEYCHAIN);

    if (savedKey && savedKey.trim().length > 0) {
      return savedKey.trim();
    }
  }

  // Ve widgetu nelze zobrazit vstupní dialog.
  if (config.runsInWidget) return null;

  const alert = new Alert();
  alert.title = "PID Odjezdy – nastavení";
  alert.message =
    "Vlož svůj Golemio API klíč. Uloží se bezpečně do lokálního Keychain v zařízení.";

  // Uložíme si přímo objekt textového pole.
  const keyField = alert.addSecureTextField(
    "Golemio API klíč",
    ""
  );

  alert.addAction("Uložit klíč");
  alert.addCancelAction("Zrušit");

  const result = await alert.presentAlert();

  // Zrušení dialogu.
  if (result === -1) return null;

  // Načteme text přímo z objektu pole.
  const value = String(keyField.text || "").trim();

  if (value.length === 0) {
    throw new Error(
      "Textové pole API klíče je prázdné. Zkus klíč zadat znovu."
    );
  }

  Keychain.set(API_KEY_KEYCHAIN, value);

  return value;
}

///////////////////////
// --- MAIN ---
///////////////////////

await main();

async function main() {
  let widget = null;
  const requestedAction =
    args && args.queryParameters
      ? args.queryParameters.pidAction
      : null;

  try {
    API_KEY = await loadGolemioApiKey();

    if (!API_KEY) {
      throw new Error(
        config.runsInWidget
          ? "Nejdříve otevři skript v aplikaci Scriptable a nastav Golemio API klíč."
          : "Golemio API klíč nebyl zadán. Bez něj nelze načíst odjezdy."
      );
    }

    // 1. Check and automatically refresh the official PID stop database.

    let meta = readTileMetadata();

    const lastUpdate = meta && meta.updatedAt
      ? new Date(meta.updatedAt).getTime()
      : 0;

    const updateIntervalMs =
      STOP_DATABASE_UPDATE_HOURS * 60 * 60 * 1000;

    const databaseNeedsUpdate =
      !meta ||
      meta.version !== TILE_VERSION ||
      meta.gridStep !== TILE_GRID_STEP ||
      !Number.isFinite(lastUpdate) ||
      Date.now() - lastUpdate >= updateIntervalMs;

    if (databaseNeedsUpdate) {
      try {
        await prepareTileDatabase();
        meta = readTileMetadata();

        if (!meta || meta.version !== TILE_VERSION) {
          throw new Error(
            "Příprava prostorové databáze se nezdařila."
          );
        }
      } catch (updateError) {
        // If a valid older database exists, keep using it when the feed is unavailable.
        if (!meta || meta.version !== TILE_VERSION) {
          throw updateError;
        }

        console.error(
          "Aktualizace databáze PID selhala, používám poslední funkční verzi: " +
          updateError
        );
      }
    }

    // 2. Optional personal stop and direction selection.
    // The setup menu is shown only when the script is opened manually.
    let settings = readUserSettings();
    ACTIVE_LANGUAGE = settings && settings.language === "en" ? "en" : "cs";
    ACTIVE_COLORS = getThemeColors(settings && settings.theme);

    if (!config.runsInWidget && requestedAction === "appearance") {
      settings = await showAppearanceMenu(settings);
      Script.complete();
      return;
    }

    if (!config.runsInWidget && requestedAction === "language") {
      settings = await showLanguageMenu(settings);
      Script.complete();
      return;
    }

    if (!config.runsInWidget && requestedAction === "settings") {
      settings = await showStopSettingsMenu(settings);
      // The widget will use the saved selection on its next refresh.
      Script.complete();
      return;
    }

    if (
      !config.runsInWidget &&
      requestedAction !== "details" &&
      requestedAction !== "refresh"
    ) {
      settings = await showStopSettingsMenu(settings);
    }

    let stopIds = [];
    let distanceMap = {};
    let gpsAccuracy = null;

    if (settings && settings.mode === "selection_incomplete") {
      throw new Error(
        "Zastávka " + settings.stopName +
        " byla vybrána, ale směr nebyl dokončen. Otevři skript v Scriptable a zkus výběr znovu."
      );
    } else if (settings && settings.mode === "custom") {
      stopIds = buildStopIdQueryList(settings.stopIds);
    } else {
      // 3. Automatic nearby-stop mode (default).

      // Opening the expanded departure board should not wait for GPS
      // when a recent location was already obtained by the widget.
      let location = null;
      let usedCachedFallback = false;
      const isDetailsAction =
        !config.runsInWidget && requestedAction === "details";

      if (isDetailsAction) {
        // The expanded board can use a last-known position up to 24 hours old.
        // Do not block opening it while waiting for a fresh GPS fix.
        location = readCachedGPSLocation(
          GPS_LOCATION_CACHE_FALLBACK_MAX_AGE_HOURS * 60
        );
      }

      // Try a fresh GPS fix when there is no recent cached position.
      // If iOS denies location access (or GPS otherwise fails), use the
      // last known position as a bounded fallback instead of showing a
      // raw Core Location error to the user.
      if (!location) {
        try {
          location = await getLocationWithTimeout(
            LOCATION_TIMEOUT_SECONDS
          );

          if (
            !location ||
            !Number.isFinite(location.latitude) ||
            !Number.isFinite(location.longitude)
          ) {
            throw new Error("GPS nevrátilo platnou polohu.");
          }

          saveCachedGPSLocation(location);
        } catch (gpsError) {
          location = readCachedGPSLocation(
            GPS_LOCATION_CACHE_FALLBACK_MAX_AGE_HOURS * 60
          );
          usedCachedFallback = !!location;

          if (!location) {
            const message = String(
              gpsError && gpsError.message || gpsError
            );

            if (
              message.includes("kCLErrorDomain") ||
              message.includes("Location") ||
              message.includes("denied")
            ) {
              throw new Error(
                "iPhone nyní neposkytl polohu a není k dispozici dostatečně čerstvá uložená poloha. " +
                "Otevři aplikaci Scriptable a zkontroluj Nastavení → Soukromí a zabezpečení → Polohové služby → Scriptable."
              );
            }

            throw gpsError;
          }

          // A fallback position is not a current GPS measurement.
          gpsAccuracy = null;
          console.warn("Using cached GPS location after GPS failure.");
        }
      }

      gpsAccuracy = usedCachedFallback
        ? null
        : location.horizontalAccuracy;

      const nearbyResult = findAndSortNearbyStops(
        location,
        localFM
      );

      const sortedStops = nearbyResult.sortedStops;
      distanceMap = nearbyResult.distanceMap;

      if (sortedStops.length === 0) {
        throw new Error(
          "V okolí nebyla nalezena žádná zastávka ani v dosahu 5 km."
        );
      }

      stopIds = getFinalStopIdList(sortedStops);
    }

    // 4. Query Golemio.

    const apiResponse = await getDepartureData(stopIds);

    if (settings && settings.mode === "custom") {
      const selectedIds = new Set(
        settings.stopIds.map(id => normalizeStopId(id))
      );

      apiResponse.departures = (apiResponse.departures || []).filter(dep =>
        dep && dep.stop &&
        selectedIds.has(normalizeStopId(dep.stop.id))
      );

      if (settings.nextStopName) {
        apiResponse.departures = await filterDeparturesByNextStop(
          apiResponse.departures,
          settings.stopName,
          settings.nextStopName
        );
      } else {
        // Compatibility with selections saved by versions before 5.10.0.
        apiResponse.departures = apiResponse.departures.filter(dep => {
          const headsign = String(
            dep.trip && dep.trip.headsign || ""
          ).trim();
          return headsign === settings.headsign;
        });
      }

      if (settings.routeMode === "single") {
        apiResponse.departures = apiResponse.departures.filter(dep =>
          String(dep.route && dep.route.short_name || "").trim() ===
          String(settings.routeShortName || "")
        );
      }

      apiResponse.stops = (apiResponse.stops || []).filter(stop =>
        stop && stop.stop_id &&
        selectedIds.has(normalizeStopId(stop.stop_id))
      );
    }

    // Match current departures with live vehicle positions. Failure is non-fatal:
    // the timetable remains usable and simply omits the Christmas indicator.
    await annotateChristmasDepartures(apiResponse.departures || []);

    if (!config.runsInWidget && requestedAction === "details") {
      await presentDepartureDetails(apiResponse, settings, distanceMap);
      Script.complete();
      return;
    }

    if (
      !apiResponse.departures ||
      apiResponse.departures.length === 0
    ) {
      widget = createErrorWidget(
        "Žádné odjezdy",
        settings && settings.mode === "custom"
          ? "Pro vybranou zastávku a směr teď nejsou dostupné žádné odjezdy."
          : "Zastávky byly nalezeny, ale API nevrátilo nadcházející odjezdy."
      );
    } else {
      widget = await createWidget(
        apiResponse,
        distanceMap,
        gpsAccuracy
      );
    }

  } catch (e) {
    console.error(e);

    widget = createErrorWidget(
      "PID – chyba",
      e.message || String(e)
    );
  }

  if (!widget) {
    widget = createErrorWidget(
      "PID – chyba",
      "Widget se nepodařilo vytvořit."
    );
  }

  await finalize(widget);
}


//////////////////////////////
// --- SCROLLABLE DEPARTURE DETAILS ---
//////////////////////////////

function getWidgetActionUrl(action) {
  const baseUrl = URLScheme.forRunningScript();
  const separator = baseUrl.includes("?") ? "&" : "?";
  return baseUrl + separator + "pidAction=" + encodeURIComponent(action);
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getRouteBadgeHex(dep) {
  const route = dep && dep.route ? dep.route : {};
  if (Number(route.type) === 0) return "#960606";

  if (Number(route.type) === 1) {
    const line = String(route.short_name || "");
    if (line === "A") return "#00954D";
    if (line === "B") return "#E67E00";
    if (line === "C") return "#DC041D";
  }

  return "#007AFF";
}

async function presentDepartureDetails(apiResponse, settings, distanceMap) {
  const now = new Date();
  const departures = (apiResponse && Array.isArray(apiResponse.departures))
    ? apiResponse.departures.slice()
    : [];

  departures.sort((a, b) => {
    const aDate = getDepartureDate(a);
    const bDate = getDepartureDate(b);
    return (aDate ? aDate.getTime() : 0) -
      (bDate ? bDate.getTime() : 0);
  });

  const modeLabel =
    settings && settings.mode === "custom"
      ? settings.stopName + " → " +
        (settings.nextStopName || settings.headsign || "vybraný směr") +
        (settings.routeMode === "single"
          ? " · linka " + settings.routeShortName
          : " · všechny linky")
      : "Automaticky podle aktuální polohy GPS";

  const visibleDepartures = departures.slice(0, MAX_DETAIL_ROWS);

  // Use the canonical stop names returned in apiResponse.stops, matching
  // the lookup performed by the widget. dep.stop.name may be missing or
  // differ from the GTFS stop_name used by the trip stop_times endpoint.
  const detailStopNames = {};
  (apiResponse && Array.isArray(apiResponse.stops) ? apiResponse.stops : [])
    .forEach(stop => {
      if (!stop || !stop.stop_id) return;
      const stopId = normalizeStopId(stop.stop_id);
      const stopName = String(stop.stop_name || "").trim();
      if (stopName) detailStopNames[stopId] = stopName;
    });

  // Reuse the same cached trip direction lookup as the widgets so the
  // expanded board can show the next stop instead of a platform letter.
  const detailNextStops = await mapWithConcurrency(
    visibleDepartures,
    2,
    async dep => {
      const stop = dep && dep.stop ? dep.stop : {};
      const originName = detailStopNames[normalizeStopId(stop.id)] ||
        String(stop.name || "");
      if (!originName) return null;

      const result = await getNextStopFromTrip(dep, originName, stop.id);
      return result ? result.stopName : null;
    }
  );

  // Group the expanded GPS board by physical stop first, then by direction.
  // Stop platforms ending in "P" share the same base stop ID and are combined.
  const stopGroups = new Map();

  visibleDepartures.forEach((dep, index) => {
    const route = dep.route || {};
    const trip = dep.trip || {};
    const stop = dep.stop || {};
    const predicted = getDepartureDate(dep) || now;
    const scheduled = dep.departure_timestamp &&
      dep.departure_timestamp.scheduled
        ? new Date(dep.departure_timestamp.scheduled)
        : null;

    const minutesUntil = Math.floor((predicted - now) / 60000);
    const timeLabel = minutesUntil > 10
      ? fmtClock(predicted)
      : (minutesUntil <= 0 ? tr("teď", "now") : minutesUntil + " min");

    let delayLabel = "";
    if (scheduled && Number.isFinite(scheduled.getTime())) {
      const delayMinutes = Math.round(
        Math.max(0, predicted - scheduled) / 60000
      );
      if (delayMinutes > 0) delayLabel =
        '<span class="delay">+' + delayMinutes + '</span>';
    }

    const indicators = [];
    if (trip.is_wheelchair_accessible) indicators.push("♿");
    if (trip.is_air_conditioned) indicators.push("❄");
    if (dep.is_christmas_vehicle) {
      indicators.push(getChristmasIndicatorHtml());
    }

    const stopId = normalizeStopId(stop.id || "");
    const baseStopId = stopId.endsWith("P")
      ? stopId.slice(0, -1)
      : stopId;
    const originName = detailStopNames[stopId] ||
      detailStopNames[baseStopId] ||
      String(stop.name || "").trim() ||
      tr("Neznámá zastávka", "Unknown stop");
    const nextStopName = detailNextStops[index]
      ? String(detailNextStops[index]).trim()
      : "";

    const stopKey = baseStopId || ("unknown-stop|" + index);
    if (!stopGroups.has(stopKey)) {
      const distance = distanceMap && typeof distanceMap[baseStopId] === "number"
        ? distanceMap[baseStopId]
        : Infinity;
      stopGroups.set(stopKey, {
        name: originName,
        distance,
        firstDeparture: predicted,
        directions: new Map()
      });
    }

    const stopGroup = stopGroups.get(stopKey);
    if (predicted < stopGroup.firstDeparture) {
      stopGroup.firstDeparture = predicted;
    }

    const directionKey = nextStopName
      ? normalizeStopName(nextStopName)
      : "__unknown_direction__";
    if (!stopGroup.directions.has(directionKey)) {
      stopGroup.directions.set(directionKey, {
        label: nextStopName
          ? originName + " → " + nextStopName
          : tr("Směr se nepodařilo určit", "Direction unavailable"),
        firstDeparture: predicted,
        rows: []
      });
    }

    const directionGroup = stopGroup.directions.get(directionKey);
    if (predicted < directionGroup.firstDeparture) {
      directionGroup.firstDeparture = predicted;
    }

    const rowHtml = `
      <div class="departure">
        <div class="route" style="background:${getRouteBadgeHex(dep)}">${escapeHtml(route.short_name || "?")}</div>
        <div class="details">
          <div class="destination">${escapeHtml(trip.headsign || tr("Neznámý směr", "Unknown direction"))} ${delayLabel} <span class="indicators">${indicators.join(" ")}</span></div>
        </div>
        <div class="time">${escapeHtml(timeLabel)}</div>
      </div>`;

    directionGroup.rows.push({
      time: predicted,
      html: rowHtml
    });
  });

  // GPS distance determines the stop order. Without GPS distance (e.g. manual
  // stop mode), retain a stable order based on the first upcoming departure.
  const rows = Array.from(stopGroups.values())
    .sort((a, b) => {
      if (a.distance !== b.distance) return a.distance - b.distance;
      return a.firstDeparture.getTime() - b.firstDeparture.getTime();
    })
    .map(stopGroup => {
      const directionsHtml = Array.from(stopGroup.directions.values())
        .sort((a, b) => a.firstDeparture.getTime() - b.firstDeparture.getTime())
        .map(directionGroup => {
          const directionRows = directionGroup.rows
            .sort((a, b) => a.time.getTime() - b.time.getTime())
            .map(row => row.html)
            .join("");
          return `
            <div class="direction-subgroup">
              <div class="direction-heading">${escapeHtml(directionGroup.label)}</div>
              <div class="group-divider"></div>
              ${directionRows}
            </div>`;
        })
        .join("");

      return `
        <section class="stop-group">
          ${directionsHtml}
        </section>`;
    })
    .join("");

  const errorText = apiResponse && apiResponse.error
    ? escapeHtml(apiResponse.error)
    : "";

  const emptyText = errorText
    ? errorText
    : "Momentálně nejsou k dispozici žádné odjezdy.";

  const themeMode = ["system", "light", "dark"].includes(settings && settings.theme)
    ? settings.theme : "system";
  const themeCss = themeMode === "dark"
    ? ":root{color-scheme:dark;--page:#000;--card:#1c1c1e;--text:#fff;--muted:#98989f;--empty:#2c2c2e;}"
    : themeMode === "light"
      ? ":root{color-scheme:light;--page:#f2f2f7;--card:#fff;--text:#171719;--muted:#68686f;--empty:#e5e5ea;}"
      : ":root{color-scheme:light dark;--page:#f2f2f7;--card:#fff;--text:#171719;--muted:#68686f;--empty:#e5e5ea;}@media(prefers-color-scheme:dark){:root{--page:#000;--card:#1c1c1e;--text:#fff;--muted:#98989f;--empty:#2c2c2e;}}";

  const html = `<!doctype html>
<html lang="${ACTIVE_LANGUAGE === "en" ? "en" : "cs"}">
<head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="color-scheme" content="light dark">
<style>
${themeCss}
* { box-sizing: border-box; }
html, body { min-height: 100%; background: var(--page); }
body {
  margin: 0; padding: 14px 16px 30px;
  font-family: -apple-system, BlinkMacSystemFont, sans-serif;
  background: var(--page); color: var(--text);
  -webkit-text-size-adjust: 100%;
}
h1 { margin: 2px 0 4px; color: var(--text); font-size: 23px; font-weight: 750; }
.subtitle { color: var(--muted); font-size: 13px; line-height: 1.4; margin-bottom: 16px; }
.count { color: var(--muted); font-size: 12px; margin: 0 0 10px; }
.stop-group { margin: 0 0 20px; }
.direction-subgroup { margin: 0 0 12px; }
.direction-heading {
  color: var(--text); font-size: 17px; line-height: 1.3;
  font-weight: 800; margin: 0 0 6px; overflow-wrap: anywhere;
}
.group-divider {
  height: 2px; border-radius: 2px; background: #e34b43;
  margin: 0 0 8px;
}
.departure {
  display: flex; align-items: center; gap: 10px;
  padding: 11px 10px; margin: 0 0 7px;
  border-radius: 13px; background: var(--card); color: var(--text);
}
.route {
  width: 43px; min-width: 43px; padding: 7px 3px;
  color: #fff; border-radius: 8px; text-align: center;
  font-size: 14px; font-weight: 800;
}
.details { min-width: 0; flex: 1; }
.destination {
  color: var(--text); font-size: 14px; font-weight: 650;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.time { min-width: 52px; text-align: right; color: var(--text); font-size: 15px; font-weight: 750; }
.delay { color: #e58b18; font-size: 11px; }
.indicators { color: #1685db; font-size: 13px; }
.christmas-indicator {
  display: inline-block;
  width: 11px;
  height: 13px;
  vertical-align: -2px;
  color: #6f7782;
}
.empty { padding: 18px 14px; border-radius: 12px; background: var(--empty); color: var(--text); font-size: 14px; }
.footer { margin-top: 16px; color: var(--muted); font-size: 11px; text-align: center; }
</style>
</head>
<body>
  <h1>${tr("PID Odjezdy", "PID Departures")}</h1>
  <div class="subtitle">${escapeHtml(modeLabel)}</div>
  <div class="count">${departures.length} ${tr("dostupných spojů · zobrazeno", "available departures · showing")} ${Math.min(departures.length, MAX_DETAIL_ROWS)}</div>
  ${rows || '<div class="empty">' + emptyText + '</div>'}
  <div class="footer">${tr("Aktualizováno v", "Updated at")} ${fmtClock(now)} · v${WIDGET_VERSION}</div>
</body>
</html>`;

  const webView = new WebView();
  await webView.loadHTML(html);
  await webView.present();
}

//////////////////////////////
// --- FINALIZE ---
//////////////////////////////

async function finalize(widget) {
  if (config.runsInWidget) {
    Script.setWidget(widget);
  } else {
    await widget.presentLarge();
  }

  Script.complete();
}

//////////////////////////////
// --- TILE DATABASE ---
//////////////////////////////

function getTileKey(lat, lon) {
  const y = Math.floor(lat / TILE_GRID_STEP);
  const x = Math.floor(lon / TILE_GRID_STEP);

  return y + "_" + x;
}

function getTilePath(key) {
  return localFM.joinPath(
    tileFolderPath,
    key + ".json"
  );
}

function readTileMetadata() {
  try {
    if (!localFM.fileExists(tileMetaPath)) {
      return null;
    }

    return JSON.parse(
      localFM.readString(tileMetaPath)
    );

  } catch (e) {
    console.error("Tile metadata error: " + e);
    return null;
  }
}

// Downloads the official PID stop register and rebuilds the local spatial tiles.
async function prepareTileDatabase() {
  console.log("Downloading official PID stop register...");

  const req = new Request(STOP_DATABASE_URL);
  req.timeoutInterval = STOP_DATABASE_TIMEOUT_SECONDS;

  let source;

  try {
    source = await req.loadJSON();
  } catch (e) {
    const status =
      req.response && req.response.statusCode
        ? " HTTP " + req.response.statusCode
        : "";

    throw new Error(
      "Oficiální databázi zastávek PID se nepodařilo stáhnout." +
      status +
      " Detail: " +
      (e.message || String(e))
    );
  }

  const groups =
    source && Array.isArray(source.stopGroups)
      ? source.stopGroups
      : [];

  if (groups.length === 0) {
    throw new Error(
      "Oficiální seznam PID neobsahuje očekávané pole stopGroups."
    );
  }

  const tiles = new Map();
  const seenIds = new Set();

  let validCount = 0;

  for (const group of groups) {
    if (!group || !Array.isArray(group.stops)) continue;

    const groupName =
      group.fullName ||
      group.name ||
      "";

    for (const stop of group.stops) {
      if (!stop || !Array.isArray(stop.gtfsIds)) continue;

      const lat = Number(
        stop.lat !== undefined ? stop.lat : group.avgLat
      );

      const lon = Number(
        stop.lon !== undefined ? stop.lon : group.avgLon
      );

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        continue;
      }

      const stopName =
        stop.altIdosName ||
        groupName;

      for (const rawId of stop.gtfsIds) {
        const id = String(rawId || "").trim();

        // Keep real PID stop IDs; ignore empty or unrelated identifiers.
        if (!/^[UT]\d+/.test(id) || seenIds.has(id)) {
          continue;
        }

        seenIds.add(id);

        const key = getTileKey(lat, lon);

        if (!tiles.has(key)) {
          tiles.set(key, []);
        }

        tiles.get(key).push([
          id,
          stopName,
          lat,
          lon
        ]);

        validCount++;
      }
    }
  }

  source = null;

  if (validCount < 1000 || tiles.size === 0) {
    throw new Error(
      "Stažená databáze obsahuje podezřele málo platných zastávek (" +
      validCount +
      "). Ponechávám případnou předchozí databázi."
    );
  }

  if (!localFM.fileExists(tileFolderPath)) {
    localFM.createDirectory(tileFolderPath, true);
  }

  let writtenTiles = 0;

  // Write all new tiles before publishing the new metadata.
  for (const [key, stops] of tiles.entries()) {
    localFM.writeString(
      getTilePath(key),
      JSON.stringify(stops)
    );

    writtenTiles++;
  }

  // Remove obsolete tiles only after all current tiles were written.
  const currentFiles = new Set(
    Array.from(tiles.keys()).map(key => key + ".json")
  );

  for (const fileName of localFM.listContents(tileFolderPath)) {
    if (
      fileName !== TILE_META_FILENAME &&
      fileName.endsWith(".json") &&
      !currentFiles.has(fileName)
    ) {
      localFM.remove(
        localFM.joinPath(tileFolderPath, fileName)
      );
    }
  }

  const now = new Date().toISOString();

  const metadata = {
    version: TILE_VERSION,
    gridStep: TILE_GRID_STEP,
    totalStops: validCount,
    tileCount: writtenTiles,
    updatedAt: now,
    source: "PID Open Data"
  };

  localFM.writeString(
    tileMetaPath,
    JSON.stringify(metadata)
  );

  console.log(
    "Official PID tiles ready: " +
    validCount +
    " stop IDs in " +
    writtenTiles +
    " tiles."
  );
}
//////////////////////////////
// --- PERSONAL STOP SETTINGS ---
//////////////////////////////


function getUserSettingsPath() {
  return localFM.joinPath(
    localFM.documentsDirectory(),
    USER_SETTINGS_FILENAME
  );
}

function readUserSettings() {
  try {
    const path = getUserSettingsPath();
    if (!localFM.fileExists(path)) return null;

    const value = JSON.parse(localFM.readString(path));

    if (
      value &&
      value.mode === "selection_incomplete" &&
      Array.isArray(value.stopIds) &&
      value.stopIds.length > 0
    ) {
      return value;
    }

    if (value && value.mode === "gps") {
      return value;
    }

    if (
      value &&
      value.mode === "custom" &&
      Array.isArray(value.stopIds) &&
      value.stopIds.length > 0 &&
      (typeof value.nextStopName === "string" ||
       typeof value.headsign === "string")
    ) {
      return value;
    }
  } catch (e) {
    console.error("User settings read error: " + e);
  }

  return null;
}

function tr(cs, en) {
  return ACTIVE_LANGUAGE === "en" ? en : cs;
}

function getThemeColors(mode) {
  const isDark = mode === "dark";
  if (mode !== "dark" && mode !== "light") return COLORS;

  const c = hex => new Color(hex);
  return Object.assign({}, COLORS, {
    background: c(isDark ? "#1C1C1E" : "#F2F2F7"),
    textPrimary: c(isDark ? "#FFFFFF" : "#000000"),
    textSecondary: c(isDark ? "#8E8E93" : "#3C3C43"),
    acBlue: c(isDark ? "#5AC8FA" : "#007AFF"),
    wheelchairBlue: c(isDark ? "#5AC8FA" : "#007AFF"),
    badgeMetroB: c(isDark ? "#FF9800" : "#E67E00")
  });
}

async function showAppearanceMenu(currentSettings) {
  const alert = new Alert();
  alert.title = tr("Vzhled", "Appearance");
  alert.message = tr("Vyber vzhled widgetu i rozšířeného seznamu spojů.", "Choose the appearance of the widget and expanded departure list.");
  alert.addAction(tr("Podle systému", "System"));
  alert.addAction(tr("Světlý", "Light"));
  alert.addAction(tr("Tmavý", "Dark"));
  alert.addAction(tr("Zpět", "Back"));
  const choice = await alert.presentAlert();
  if (choice === 3 || choice < 0) return currentSettings;

  const theme = ["system", "light", "dark"][choice];
  const value = Object.assign({}, currentSettings || { mode: "gps" }, { theme });
  if (!value.mode) value.mode = "gps";
  saveUserSettings(value);
  ACTIVE_COLORS = getThemeColors(theme);

  const saved = new Alert();
  saved.title = tr("Vzhled uložen", "Appearance saved");
  saved.message = tr("Změna se projeví při příštím obnovení widgetu.", "The change will take effect the next time the widget refreshes.");
  saved.addAction(tr("OK", "OK"));
  await saved.presentAlert();
  return value;
}

async function showLanguageMenu(currentSettings) {
  const alert = new Alert();
  alert.title = "Jazyk / Language";
  alert.message = tr("Vyber jazyk widgetu a jeho nastavení.", "Choose the language of the widget and its settings.");
  alert.addAction("🇨🇿 Čeština");
  alert.addAction("🇬🇧 English");
  alert.addAction(tr("Zpět", "Back"));

  const choice = await alert.presentAlert();
  if (choice === 2 || choice < 0) return currentSettings;

  const language = choice === 1 ? "en" : "cs";
  const value = Object.assign({}, currentSettings || { mode: "gps" }, { language });
  if (!value.mode) value.mode = "gps";
  saveUserSettings(value);
  ACTIVE_LANGUAGE = language;

  const saved = new Alert();
  saved.title = tr("Jazyk uložen", "Language saved");
  saved.message = tr("Změna se projeví při příštím obnovení widgetu.", "The change will take effect the next time the widget refreshes.");
  saved.addAction("OK");
  await saved.presentAlert();
  return value;
}

function saveUserSettings(value) {
  localFM.writeString(
    getUserSettingsPath(),
    JSON.stringify(value)
  );
}

function normalizeStopId(value) {
  const id = String(value || "");
  return id.endsWith("P") ? id.slice(0, -1) : id;
}

function buildStopIdQueryList(ids) {
  const result = new Set();

  for (const rawId of ids || []) {
    const base = normalizeStopId(rawId);
    if (!base) continue;

    result.add(base);
    result.add(base + "P");
  }

  return Array.from(result);
}

function getAllDatabaseStops() {
  const result = new Map();

  if (!localFM.fileExists(tileFolderPath)) return [];

  for (const fileName of localFM.listContents(tileFolderPath)) {
    if (
      fileName === TILE_META_FILENAME ||
      !fileName.endsWith(".json")
    ) continue;

    try {
      const rows = JSON.parse(
        localFM.readString(
          localFM.joinPath(tileFolderPath, fileName)
        )
      );

      if (!Array.isArray(rows)) continue;

      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 4) continue;

        const id = String(row[0] || "");
        const name = String(row[1] || "").trim();

        if (!id || !name) continue;

        // Group all platforms/IDs belonging to the same named stop.
        const key = name.toLocaleLowerCase("cs");

        if (!result.has(key)) {
          result.set(key, {
            name: name,
            ids: new Set()
          });
        }

        result.get(key).ids.add(normalizeStopId(id));
      }
    } catch (e) {
      console.error("Stop tile search error: " + e);
    }
  }

  return Array.from(result.values())
    .map(item => ({
      name: item.name,
      ids: Array.from(item.ids)
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "cs"));
}

async function askForStopSearch() {
  const alert = new Alert();
  alert.title = "Vybrat zastávku";
  alert.message =
    "Zadej celý název nebo jeho část. Vyhledává se v aktuální databázi zastávek PID.";
  const searchField = alert.addTextField("Např. Jana Masaryka", "");
  alert.addAction("Vyhledat");
  alert.addCancelAction("Zrušit");

  // Use present() as in the Scriptable text-field examples. Read the
  // value through both supported accessors for compatibility.
  const result = await alert.present();

  const alertValue = String(alert.textFieldValue(0) || "");
  const fieldValue = String(searchField.text || "");
  const rawValue = alertValue || fieldValue;
  const query = rawValue.trim().toLocaleLowerCase("cs");

  if (result !== 0 || !query) {
    const diagnostic = new Alert();
    diagnostic.title = "Vyhledávání nebylo potvrzeno";
    diagnostic.message =
      "Výsledek vstupního dialogu: " + result +
      "\nHodnota Alert.textFieldValue: " + (alertValue || "(prázdná)") +
      "\nHodnota TextField.text: " + (fieldValue || "(prázdná)") +
      "\nDélka výsledného textu: " + rawValue.length +
      "\n\nOčekávaná akce „Vyhledat“ má vrátit hodnotu 0.";
    diagnostic.addAction("Zkusit znovu");
    diagnostic.addCancelAction("Zrušit");
    if (await diagnostic.presentAlert() === 0) return askForStopSearch();
    return null;
  }

  return query;
}

async function chooseStopFromDatabase() {
  const allStops = getAllDatabaseStops();

  if (allStops.length === 0) {
    throw new Error(
      "V místní databázi nejsou dostupné zastávky. Nejdříve spusť aktualizaci databáze."
    );
  }

  // Avoid the Scriptable Alert text-field issue on some devices.
  // Browse stops by their initial letter, then select from paginated results.
  const letterCounts = new Map();
  for (const stop of allStops) {
    const letter = stop.name.charAt(0).toLocaleUpperCase("cs");
    letterCounts.set(letter, (letterCounts.get(letter) || 0) + 1);
  }

  const letters = Array.from(letterCounts.keys()).sort((a, b) =>
    a.localeCompare(b, "cs")
  );

  while (true) {
    const letterAlert = new Alert();
    letterAlert.title = tr("Vyber počáteční písmeno", "Choose a starting letter");
    letterAlert.message = tr("Zastávky jsou seřazené podle názvu. Vyber písmeno, kterým začíná hledaná zastávka.", "Stops are sorted by name. Choose the first letter of the stop.");

    letters.forEach(letter =>
      letterAlert.addAction(letter + " · " + letterCounts.get(letter))
    );
    letterAlert.addAction(tr("Zpět", "Back"));

    const letterChoice = await letterAlert.presentAlert();
    if (letterChoice === letters.length || letterChoice < 0) return { __backToStopMethod: true };
    if (letterChoice >= letters.length) continue;

    const selectedLetter = letters[letterChoice];
    const matches = allStops.filter(
      stop => stop.name.charAt(0).toLocaleUpperCase("cs") === selectedLetter
    );

    let page = 0;
    const pageSize = 20;

    while (true) {
      const pageItems = matches.slice(page * pageSize, (page + 1) * pageSize);
      const hasNextPage = (page + 1) * pageSize < matches.length;

      const listAlert = new Alert();
      listAlert.title = tr("Zastávky – ", "Stops – ") + selectedLetter;
      listAlert.message = tr("Strana ", "Page ") + (page + 1) + " · " + matches.length + tr(" zastávek. Vyber konkrétní zastávku.", " stops. Choose a stop.");

      pageItems.forEach(item =>
        listAlert.addAction(item.name + " · " + item.ids.length + " ID")
      );

      if (hasNextPage) {
        listAlert.addAction(tr("Další výsledky", "More results"));
      }
      listAlert.addAction(tr("Změnit písmeno", "Choose another letter"));
      listAlert.addAction(tr("Zpět", "Back"));

      const choice = await listAlert.presentAlert();

      if (choice >= 0 && choice < pageItems.length) {
        return pageItems[choice];
      }

      const nextPageIndex = pageItems.length;
      const changeLetterIndex = pageItems.length + (hasNextPage ? 1 : 0);

      if (hasNextPage && choice === nextPageIndex) {
        page++;
        continue;
      }

      const backIndex = changeLetterIndex + 1;
      if (choice === changeLetterIndex || choice === backIndex || choice < 0) {
        // Back from the stop list returns to the letter selector.
        break;
      }

      return null;
    }
  }
}

async function chooseStopForManualSelection(preferredMethod) {
  // When returning from the direction picker, reopen the same stop source
  // directly. Back from that list then unwinds to the method selector.
  let method = preferredMethod || null;

  while (true) {
    if (!method) {
      const alert = new Alert();
      alert.title = tr("Způsob výběru zastávky", "How would you like to choose a stop?");
      alert.message = tr("Jak chceš zastávku najít?", "How would you like to find the stop?");
      alert.addAction(tr("Nejbližší zastávky podle GPS", "Nearby stops using GPS"));
      alert.addAction(tr("Kompletní seznam zastávek", "Full list of stops"));
      alert.addAction(tr("Zpět", "Back"));

      const choice = await alert.presentAlert();
      if (choice === 0) method = "nearby";
      else if (choice === 1) method = "database";
      else return null;
    }

    if (method === "nearby") {
      const stop = await chooseStopFromNearbyGPS();
      if (stop) return Object.assign({}, stop, { __selectionMethod: "nearby" });
      method = null;
      continue;
    }

    if (method === "database") {
      const stop = await chooseStopFromDatabase();
      if (stop && stop.__backToStopMethod) {
        method = null;
        continue;
      }
      if (stop) return Object.assign({}, stop, { __selectionMethod: "database" });
      method = null;
      continue;
    }

    method = null;
  }
}

async function chooseStopFromNearbyGPS() {
  // Show nearby stops immediately from the last-known location.
  // Request a fresh GPS fix only when no usable cache exists.
  let location = readCachedGPSLocation(
    GPS_LOCATION_CACHE_FALLBACK_MAX_AGE_HOURS * 60
  );

  if (!location) {
    try {
      location = await getLocationWithTimeout(LOCATION_TIMEOUT_SECONDS);
      if (
        !location ||
        !Number.isFinite(location.latitude) ||
        !Number.isFinite(location.longitude)
      ) {
        throw new Error("GPS nevrátilo platnou polohu.");
      }
      saveCachedGPSLocation(location);
    } catch (gpsError) {
      const alert = new Alert();
      alert.title = "Poloha není dostupná";
      alert.message =
        "Nepodařilo se získat aktuální polohu a není k dispozici uložená poloha mladší než 24 hodin. Zkontroluj oprávnění polohy pro Scriptable.";
      alert.addAction("Rozumím");
      await alert.presentAlert();
      return null;
    }
  }

  const nearby = scanTiles(
    location,
    FALLBACK_RADIUS_METERS,
    localFM
  );

  if (nearby.length === 0) {
    const alert = new Alert();
    alert.title = "Žádné blízké zastávky";
    alert.message =
      "V okolí 5 km nebyla nalezena žádná zastávka. Můžeš použít kompletní seznam zastávek.";
    alert.addAction("Rozumím");
    await alert.presentAlert();
    return null;
  }

  // Group platforms belonging to the same named stop and keep its nearest distance.
  const grouped = new Map();
  for (const item of nearby) {
    const key = normalizeStopName(item.name);
    if (!key) continue;

    if (!grouped.has(key)) {
      grouped.set(key, {
        name: item.name,
        ids: new Set(),
        distance: item.distance
      });
    }

    const entry = grouped.get(key);
    entry.ids.add(normalizeStopId(item.id));
    if (item.distance < entry.distance) entry.distance = item.distance;
  }

  const stops = Array.from(grouped.values())
    .map(item => ({
      name: item.name,
      ids: Array.from(item.ids),
      distance: item.distance
    }))
    .sort((a, b) => a.distance - b.distance);

  const pageSize = 20;
  let page = 0;

  while (true) {
    const pageItems = stops.slice(page * pageSize, (page + 1) * pageSize);
    const hasNextPage = (page + 1) * pageSize < stops.length;

    const listAlert = new Alert();
    listAlert.title = tr("Nejbližší zastávky", "Nearby stops");
    listAlert.message = tr("Seřazeno podle vzdálenosti od uložené polohy. Vyber zastávku.", "Sorted by distance from the saved location. Choose a stop.");

    pageItems.forEach(item => {
      const distanceLabel = item.distance < 1000
        ? Math.round(item.distance) + " m"
        : (item.distance / 1000).toFixed(1).replace(".", ",") + " km";
      listAlert.addAction(item.name + " · " + distanceLabel);
    });

    if (hasNextPage) listAlert.addAction(tr("Další výsledky", "More results"));
    listAlert.addAction(tr("Zpět", "Back"));

    const choice = await listAlert.presentAlert();

    if (choice >= 0 && choice < pageItems.length) {
      const selected = pageItems[choice];
      return {
        name: selected.name,
        ids: selected.ids
      };
    }

    if (hasNextPage && choice === pageItems.length) {
      page++;
      continue;
    }

    // The explicit final action is the Back button.
    if (choice === pageItems.length + (hasNextPage ? 1 : 0) || choice < 0) {
      return null;
    }

    return null;
  }
}

function normalizeStopName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getTripNextStopCachePath() {
  return localFM.joinPath(
    localFM.documentsDirectory(),
    TRIP_NEXT_STOP_CACHE_FILENAME
  );
}

function loadTripNextStopCache() {
  if (tripNextStopCache) return tripNextStopCache;
  tripNextStopCache = {};
  try {
    const path = getTripNextStopCachePath();
    if (localFM.fileExists(path)) {
      const parsed = JSON.parse(localFM.readString(path));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        tripNextStopCache = parsed;
      }
    }
  } catch (e) {
    console.error("Cache pořadí zastávek nelze načíst: " + e);
  }
  return tripNextStopCache;
}

function saveTripNextStopCache() {
  try {
    localFM.writeString(
      getTripNextStopCachePath(),
      JSON.stringify(loadTripNextStopCache())
    );
  } catch (e) {
    console.error("Cache pořadí zastávek nelze uložit: " + e);
  }
}

async function getNextStopFromTrip(dep, selectedStopName, selectedStopId) {
  const tripId = String(dep && dep.trip && dep.trip.id || "").trim();
  if (!tripId) return null;

  const cache = loadTripNextStopCache();
  const normalizedStopId = normalizeStopId(selectedStopId);
  const cacheStopKey = normalizedStopId
    ? "id:" + normalizedStopId
    : "name:" + normalizeStopName(selectedStopName);
  const cacheKey = cacheStopKey + "|" + tripId;
  const cached = cache[cacheKey];
  const cacheAge = cached && cached.updatedAt
    ? Date.now() - new Date(cached.updatedAt).getTime()
    : Infinity;

  if (
    cached &&
    Number.isFinite(cacheAge) &&
    cacheAge >= 0 &&
    cacheAge < TRIP_NEXT_STOP_CACHE_HOURS * 60 * 60 * 1000
  ) {
    if (cached.nextStopName) {
      return {
        tripId,
        stopName: cached.nextStopName,
        route: String(dep.route && dep.route.short_name || "?"),
        headsign: String(dep.trip && dep.trip.headsign || "")
      };
    }
    // A terminal stop is a valid negative result. Older empty cache entries
    // without this flag are treated as unresolved and retried.
    if (cached.terminal === true) return null;
  }

  const url =
    "https://api.golemio.cz/v2/public/gtfs/trips/" +
    encodeURIComponent(tripId) +
    "?scopes[]=info&scopes[]=stop_times";
  let payload = null;
  let lastError = null;

  // GTFS trip lookups can be temporarily rate-limited, especially when the
  // expanded board resolves many later departures at once.
  for (let attempt = 0; attempt < 3; attempt++) {
    const req = new Request(url);
    req.timeoutInterval = API_TIMEOUT_SECONDS;
    req.headers = {
      "Accept": "application/json",
      "X-Access-Token": API_KEY
    };

    try {
      payload = await req.loadJSON();

      const status = req.response && req.response.statusCode
        ? req.response.statusCode
        : 0;

      if (status === 429 || status >= 500) {
        throw new Error("Golemio GTFS HTTP " + status);
      }

      if (status >= 400) {
        throw new Error("Golemio GTFS HTTP " + status);
      }

      break;
    } catch (e) {
      lastError = e;
      const status = req.response && req.response.statusCode
        ? req.response.statusCode
        : 0;
      const retryable = status === 0 || status === 429 || status >= 500;

      if (!retryable || attempt === 2) {
        console.warn(
          "Směr spoje " + tripId + " se nepodařilo načíst: " +
          (e.message || String(e))
        );
        throw e;
      }

      await waitForMilliseconds(attempt === 0 ? 1200 : 2500);
    }
  }

  if (!payload) {
    throw lastError || new Error("Golemio GTFS nevrátilo data spoje.");
  }

  const trip = payload && payload.data ? payload.data : payload;
  const collection = trip && trip.stop_times;
  const features = collection && Array.isArray(collection.features)
    ? collection.features.slice()
    : [];

  features.sort((a, b) => {
    const pa = a && a.properties ? a.properties : {};
    const pb = b && b.properties ? b.properties : {};
    return Number(pa.stop_sequence || 0) - Number(pb.stop_sequence || 0);
  });

  // Prefer the exact GTFS stop ID. Names are only a fallback because one
  // public stop can have several platform IDs and names may repeat in a trip.
  let index = -1;
  if (normalizedStopId) {
    index = features.findIndex(feature => {
      const p = feature && feature.properties ? feature.properties : {};
      return normalizeStopId(p.stop_id) === normalizedStopId;
    });
  }

  if (index < 0) {
    const selected = normalizeStopName(selectedStopName);
    index = features.findIndex(feature => {
      const p = feature && feature.properties ? feature.properties : {};
      return normalizeStopName(p.stop_name) === selected;
    });
  }

  // Do not cache a failed match: transient/incomplete data must be retried
  // on the next refresh rather than hiding the direction for 24 hours.
  if (index < 0) return null;

  const next = index + 1 < features.length
    ? features[index + 1].properties
    : null;
  const nextStopName = next && next.stop_name
    ? String(next.stop_name).trim()
    : null;
  const updatedAt = new Date().toISOString();

  if (nextStopName) {
    cache[cacheKey] = { nextStopName, updatedAt };
    saveTripNextStopCache();
  } else {
    // Cache only a confirmed end-of-trip result, not an unsuccessful lookup.
    cache[cacheKey] = { nextStopName: null, terminal: true, updatedAt };
    saveTripNextStopCache();
  }

  return nextStopName
    ? {
        tripId,
        stopName: nextStopName,
        route: String(dep.route && dep.route.short_name || "?"),
        headsign: String(dep.trip && dep.trip.headsign || "")
      }
    : null;
}

async function mapWithConcurrency(items, limit, callback) {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) return;
        try {
          results[index] = await callback(items[index], index);
        } catch (e) {
          results[index] = null;
        }
      }
    }
  );

  await Promise.all(workers);
  return results;
}

async function filterDeparturesByNextStop(departures, selectedStopName, wantedNextStop) {
  const results = await mapWithConcurrency(departures || [], 6, async dep => {
    const next = await getNextStopFromTrip(dep, selectedStopName, dep && dep.stop && dep.stop.id);
    return next && normalizeStopName(next.stopName) === normalizeStopName(wantedNextStop)
      ? dep
      : null;
  });
  return results.filter(Boolean);
}

async function chooseDirectionForStop(stop) {
  const ids = buildStopIdQueryList(stop.ids);
  const response = await getDepartureData(ids);
  const departures = response.departures || [];
  const sampled = departures.slice(0, 24);

  const nextStops = await mapWithConcurrency(sampled, 6, async dep =>
    await getNextStopFromTrip(dep, stop.name, dep && dep.stop && dep.stop.id)
  );

  const directions = new Map();
  for (let i = 0; i < nextStops.length; i++) {
    const item = nextStops[i];
    const dep = sampled[i];
    if (!item || !dep || !dep.stop || !dep.stop.id) continue;

    const key = normalizeStopName(item.stopName);
    if (!directions.has(key)) {
      directions.set(key, {
        nextStopName: item.stopName,
        routes: new Set(),
        stopIds: new Set(),
        tripCount: 0
      });
    }

    const group = directions.get(key);
    group.routes.add(String(dep.route && dep.route.short_name || "?"));
    group.stopIds.add(String(dep.stop.id));
    group.tripCount++;
  }

  const options = Array.from(directions.values())
    .sort((a, b) => a.nextStopName.localeCompare(b.nextStopName, "cs"));

  if (options.length === 0) {
    const alert = new Alert();
    alert.title = tr("Směry nejsou dostupné", "Directions unavailable");
    alert.message =
      "Pro zastávku " + stop.name +
      " se nepodařilo načíst následující zastávky z jízdních řádů. Zkus to prosím znovu.";
    alert.addAction("OK");
    await alert.presentAlert();
    return null;
  }

  const alert = new Alert();
  alert.title = tr("Vyber směr", "Choose direction");
  alert.message = tr("Směr určuje první zastávka za ", "The direction is defined by the first stop after ") + stop.name + tr(". Zobrazí se všechny linky, které pokračují přes tuto zastávku.", ". All routes continuing through this stop will be shown.");

  options.forEach(item => {
    const routes = Array.from(item.routes).sort((a, b) =>
      a.localeCompare(b, "cs")
    );
    alert.addAction(
      item.nextStopName + " · " + tr("linky ", "routes ") + routes.join(", ")
    );
  });
  alert.addAction(tr("Zpět", "Back"));

  const choice = await alert.presentAlert();
  if (choice < 0 || choice >= options.length) return null;

  const selected = options[choice];
  return {
    nextStopName: selected.nextStopName,
    stopIds: Array.from(selected.stopIds),
    routes: Array.from(selected.routes).sort((a, b) =>
      a.localeCompare(b, "cs")
    )
  };
}

async function chooseRoutesForDirection(direction) {
  const routes = direction.routes || [];
  const alert = new Alert();
  alert.title = tr("Jaké linky zobrazovat?", "Which routes should be shown?");
  alert.message =
    tr("Směr: ", "Direction: ") + direction.nextStopName +
    "\n" + tr("Můžeš zobrazit všechny linky v tomto směru, nebo jen jednu vybranou.", "Show all routes in this direction or select a single route.");

  alert.addAction(tr("Všechny linky v tomto směru", "All routes in this direction"));
  routes.forEach(route =>
    alert.addAction(tr("Pouze linka ", "Route ") + route)
  );
  alert.addAction(tr("Zpět", "Back"));

  const choice = await alert.presentAlert();
  if (choice < 0 || choice > routes.length) return null;

  if (choice === 0) {
    return {
      routeMode: "all",
      routeShortName: null
    };
  }

  const routeIndex = choice - 1;
  if (routeIndex >= 0 && routeIndex < routes.length) {
    return {
      routeMode: "single",
      routeShortName: routes[routeIndex]
    };
  }

  return null;
}

async function showStopSettingsMenu(currentSettings) {
  while (true) {
    const alert = new Alert();
    alert.title = tr("PID Odjezdy – nastavení", "PID Departures – Settings");
    const databaseStopCount = getAllDatabaseStops().length;
    const currentModeText =
      currentSettings && currentSettings.mode === "custom"
        ? tr("Aktuálně: ", "Current: ") + currentSettings.stopName + " → " + (currentSettings.nextStopName || currentSettings.headsign)
        : tr("Aktuálně se používá automatické vyhledávání podle GPS.", "Currently using automatic GPS-based stop detection.");

    alert.message =
      currentModeText +
      "\n" + tr("Databáze zastávek: ", "Stops database: ") + databaseStopCount +
      "\n" + tr("Režim spuštění: ", "Run mode: ") + (config.runsInWidget ? "widget" : "Scriptable app");

    alert.addAction(tr("Vybrat zastávku a směr", "Choose stop and direction"));
    alert.addAction(tr("Používat automaticky podle GPS", "Use automatic GPS detection"));
    alert.addAction(tr("Vzhled widgetu a seznamu", "Widget and list appearance"));
    alert.addAction("Jazyk / Language");
    if (currentSettings && currentSettings.mode === "custom") {
      alert.addDestructiveAction(tr("Zrušit vlastní výběr", "Clear custom selection"));
    }
    alert.addCancelAction(tr("Pokračovat beze změny", "Continue without changes"));

    const choice = await alert.presentAlert();
    if (choice === 0) {
      // Navigation stack:
      // stop method -> stop -> direction -> route filter.
      // Back from direction returns to stop selection; Back from route
      // filter returns to direction selection without losing the stop.
      let selectionSaved = false;
      let selectionMethod = null;

      while (!selectionSaved) {
        const stop = await chooseStopForManualSelection(selectionMethod);
        if (!stop) break;
        selectionMethod = stop.__selectionMethod || null;

        let returnToStopSelection = false;

        while (!returnToStopSelection && !selectionSaved) {
          const direction = await chooseDirectionForStop(stop);
          if (!direction) {
            // Back at the direction picker means choose another stop.
            returnToStopSelection = true;
            break;
          }

          const routeSelection = await chooseRoutesForDirection(direction);
          if (!routeSelection) {
            // Back at route filter means return to direction picker.
            continue;
          }

          const updatedSettings = {
            mode: "custom",
            stopName: stop.name,
            stopIds: stop.ids,
            nextStopName: direction.nextStopName,
            routeMode: routeSelection.routeMode,
            routeShortName: routeSelection.routeShortName,
            theme: currentSettings && currentSettings.theme ? currentSettings.theme : "system",
            language: currentSettings && currentSettings.language ? currentSettings.language : ACTIVE_LANGUAGE,
            updatedAt: new Date().toISOString()
          };
          currentSettings = updatedSettings;
          saveUserSettings(currentSettings);

          const routeDescription = routeSelection.routeMode === "all"
            ? tr("všechny linky", "all routes")
            : tr("linka ", "route ") + routeSelection.routeShortName;
          const saved = new Alert();
          saved.title = tr("Nastavení uloženo", "Settings saved");
          saved.message = stop.name + " → " + direction.nextStopName + "\n" + routeDescription;
          saved.addAction(tr("Pokračovat", "Continue"));
          await saved.presentAlert();
          selectionSaved = true;
        }
      }

      if (selectionSaved) return currentSettings;
      continue;
    }
    if (choice === 1) {
      currentSettings = Object.assign({}, currentSettings || {}, { mode: "gps" });
      saveUserSettings(currentSettings);
      return currentSettings;
    }
    if (choice === 2) {
      currentSettings = await showAppearanceMenu(currentSettings);
      continue;
    }
    if (choice === 3) {
      currentSettings = await showLanguageMenu(currentSettings);
      continue;
    }
    if (currentSettings && currentSettings.mode === "custom" && choice === 4) {
      currentSettings = Object.assign({}, currentSettings, { mode: "gps" });
      saveUserSettings(currentSettings);
      return currentSettings;
    }
    return currentSettings;
  }
}

//////////////////////////////
// --- SPATIAL SEARCH ---
//////////////////////////////

function scanTiles(location, radiusMeters, fm) {
  const lat = location.latitude;
  const lon = location.longitude;

  const latMetersPerTile = 111000 * TILE_GRID_STEP;

  const cosLatitude = Math.max(
    0.01,
    Math.abs(Math.cos(lat * Math.PI / 180))
  );

  const lonMetersPerTile =
    111000 * cosLatitude * TILE_GRID_STEP;

  const latRange =
    Math.floor(radiusMeters / latMetersPerTile) + 1;

  const lonRange =
    Math.floor(radiusMeters / lonMetersPerTile) + 1;

  const centerY = Math.floor(lat / TILE_GRID_STEP);
  const centerX = Math.floor(lon / TILE_GRID_STEP);

  const nearby = [];

  for (let dy = -latRange; dy <= latRange; dy++) {
    for (let dx = -lonRange; dx <= lonRange; dx++) {

      const key =
        (centerY + dy) + "_" + (centerX + dx);

      const path = getTilePath(key);

      if (!fm.fileExists(path)) continue;

      let rows;

      try {
        rows = JSON.parse(
          fm.readString(path)
        );
      } catch (e) {
        console.error("Tile read error " + key + ": " + e);
        continue;
      }

      if (!Array.isArray(rows)) continue;

      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 4) {
          continue;
        }

        const id = String(row[0]);
        const name = row[1] || "";
        const stopLat = Number(row[2]);
        const stopLon = Number(row[3]);

        if (
          !Number.isFinite(stopLat) ||
          !Number.isFinite(stopLon)
        ) {
          continue;
        }

        const d = haversineDistance(
          lat,
          lon,
          stopLat,
          stopLon
        );

        if (d <= radiusMeters) {
          nearby.push({
            id: id,
            name: name,
            distance: d
          });
        }
      }

      rows = null;
    }
  }

  nearby.sort((a, b) => a.distance - b.distance);

  return nearby;
}

function findAndSortNearbyStops(location, fm) {
  let nearby = scanTiles(
    location,
    SEARCH_RADIUS_METERS,
    fm
  );

  if (nearby.length === 0) {
    const fallback = scanTiles(
      location,
      FALLBACK_RADIUS_METERS,
      fm
    );

    if (fallback.length > 0) {
      nearby = fallback.slice(0, 1);
    }
  }

  const distanceMap = {};

  nearby.forEach(stop => {
    const baseId = stop.id.endsWith("P")
      ? stop.id.slice(0, -1)
      : stop.id;

    if (
      typeof distanceMap[baseId] !== "number" ||
      stop.distance < distanceMap[baseId]
    ) {
      distanceMap[baseId] = stop.distance;
    }
  });

  return {
    sortedStops: nearby,
    distanceMap: distanceMap
  };
}

//////////////////////////////
// --- GPS ---
//////////////////////////////

function getGPSLocationCachePath() {
  return localFM.joinPath(
    localFM.documentsDirectory(),
    GPS_LOCATION_CACHE_FILENAME
  );
}

function readCachedGPSLocation(maxAgeMinutes = GPS_LOCATION_CACHE_MAX_AGE_MINUTES) {
  try {
    const path = getGPSLocationCachePath();
    if (!localFM.fileExists(path)) return null;

    const cached = JSON.parse(localFM.readString(path));
    if (
      !cached ||
      !Number.isFinite(cached.latitude) ||
      !Number.isFinite(cached.longitude) ||
      !Number.isFinite(cached.savedAt)
    ) {
      return null;
    }

    const ageMs = Date.now() - cached.savedAt;
    const maxAgeMs =
      maxAgeMinutes * 60 * 1000;

    if (ageMs < 0 || ageMs > maxAgeMs) {
      return null;
    }

    return {
      latitude: cached.latitude,
      longitude: cached.longitude,
      horizontalAccuracy:
        Number.isFinite(cached.horizontalAccuracy)
          ? cached.horizontalAccuracy
          : null
    };
  } catch (e) {
    console.error("GPS cache read error: " + e);
    return null;
  }
}

function saveCachedGPSLocation(location) {
  try {
    if (
      !location ||
      !Number.isFinite(location.latitude) ||
      !Number.isFinite(location.longitude)
    ) {
      return;
    }

    const value = {
      latitude: location.latitude,
      longitude: location.longitude,
      horizontalAccuracy:
        Number.isFinite(location.horizontalAccuracy)
          ? location.horizontalAccuracy
          : null,
      savedAt: Date.now()
    };

    localFM.writeString(
      getGPSLocationCachePath(),
      JSON.stringify(value)
    );
  } catch (e) {
    console.error("GPS cache write error: " + e);
  }
}

async function getLocationWithTimeout(seconds = 20) {
  let timer = null;

  const timeout = new Promise((resolve, reject) => {
    timer = Timer.schedule(
      seconds * 1000,
      false,
      () => {
        reject(
          new Error(
            "GPS timeout po " + seconds + " sekundách."
          )
        );
      }
    );
  });

  try {
    return await Promise.race([
      Location.current(),
      timeout
    ]);
  } finally {
    if (timer) {
      timer.invalidate();
    }
  }
}

//////////////////////////////
// --- DISTANCE ---
//////////////////////////////

function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;

  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;

  const deltaPhi = (lat2 - lat1) * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;

  const a =
    Math.sin(deltaPhi / 2) ** 2 +
    Math.cos(phi1) *
    Math.cos(phi2) *
    Math.sin(deltaLambda / 2) ** 2;

  return 2 * R * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );
}

//////////////////////////////
// --- STOP IDS ---
//////////////////////////////

function getFinalStopIdList(sortedStops) {
  const idSet = new Set();

  const list = SORT_BY_CLOSEST_STOP_ONLY
    ? sortedStops.slice(0, 1)
    : sortedStops;

  list.forEach(stop => {
    const base = stop.id.endsWith("P")
      ? stop.id.slice(0, -1)
      : stop.id;

    idSet.add(base);
    idSet.add(base + "P");
  });

  return Array.from(idSet);
}

//////////////////////////////
// --- GOLEMIO API ---
//////////////////////////////

async function waitForMilliseconds(milliseconds) {
  await new Promise(resolve => {
    const timer = Timer.schedule(
      milliseconds,
      false,
      () => resolve()
    );
  });
}

async function getDepartureData(stopIds) {
  const idParams = stopIds
    .map(id => "ids[]=" + encodeURIComponent(id))
    .join("&");

  const url =
    "https://api.golemio.cz/v2/pid/departureboards?" +
    idParams +
    "&limit=60&minutesAfter=90&includeMetroTrains=true";

  // Golemio may temporarily rate-limit requests (HTTP 429).
  // Retry a couple of times with increasing pauses before reporting an error.
  for (let attempt = 0; attempt < 3; attempt++) {
    const req = new Request(url);
    req.timeoutInterval = API_TIMEOUT_SECONDS;
    req.headers = {
      "X-Access-Token": API_KEY,
      "Accept": "application/json"
    };

    try {
      const response = await req.loadJSON();

      if (
        response &&
        Array.isArray(response.departures)
      ) {
        return response;
      }

      const status = req.response && req.response.statusCode
        ? req.response.statusCode
        : 0;

      if (status === 429 && attempt < 2) {
        await waitForMilliseconds(attempt === 0 ? 2000 : 4000);
        continue;
      }

      if (status === 429) {
        throw new Error(
          "Golemio API je momentálně přetížené požadavky (HTTP 429). Počkej prosím chvíli a zkus to znovu."
        );
      }

      throw new Error(
        "Golemio API nevrátilo platné pole departures."
      );

    } catch (e) {
      const status = req.response && req.response.statusCode
        ? req.response.statusCode
        : 0;

      if (status === 429 && attempt < 2) {
        await waitForMilliseconds(attempt === 0 ? 2000 : 4000);
        continue;
      }

      if (status === 429) {
        throw new Error(
          "Golemio API je momentálně přetížené požadavky (HTTP 429). Počkej prosím chvíli a zkus to znovu."
        );
      }

      if (
        e &&
        e.message &&
        e.message.includes("Golemio API nevrátilo platné pole departures")
      ) {
        throw e;
      }

      const statusText = status ? " HTTP " + status : "";
      throw new Error(
        "Golemio API chyba." +
        statusText +
        " Detail: " +
        (e.message || String(e))
      );
    }
  }

  throw new Error(
    "Golemio API je momentálně přetížené požadavky (HTTP 429). Počkej prosím chvíli a zkus to znovu."
  );
}

//////////////////////////////
// --- CHRISTMAS FLEET ---
//////////////////////////////

function getChristmasVehicleCachePath() {
  return localFM.joinPath(
    localFM.documentsDirectory(),
    CHRISTMAS_VEHICLE_CACHE_FILENAME
  );
}

function readChristmasVehicleCache() {
  try {
    const path = getChristmasVehicleCachePath();
    if (!localFM.fileExists(path)) return null;

    const parsed = JSON.parse(localFM.readString(path));
    if (
      parsed &&
      parsed.updatedAt &&
      parsed.byTripId &&
      typeof parsed.byTripId === "object"
    ) {
      return parsed;
    }
  } catch (e) {
    console.warn("Cache vánočních vozidel nelze načíst: " + e);
  }

  return null;
}

function saveChristmasVehicleCache(byTripId) {
  try {
    localFM.writeString(
      getChristmasVehicleCachePath(),
      JSON.stringify({
        updatedAt: new Date().toISOString(),
        byTripId
      })
    );
  } catch (e) {
    console.warn("Cache vánočních vozidel nelze uložit: " + e);
  }
}

async function fetchChristmasVehicleTripMap() {
  const byTripId = {};

  for (
    let page = 0;
    page < CHRISTMAS_VEHICLE_MAX_PAGES;
    page++
  ) {
    const offset = page * CHRISTMAS_VEHICLE_PAGE_SIZE;
    const url =
      "https://api.golemio.cz/v2/vehiclepositions" +
      "?limit=" + CHRISTMAS_VEHICLE_PAGE_SIZE +
      "&offset=" + offset;

    const req = new Request(url);
    req.timeoutInterval = API_TIMEOUT_SECONDS;
    req.headers = {
      "X-Access-Token": API_KEY,
      "Accept": "application/json"
    };

    const response = await req.loadJSON();
    const features = response && Array.isArray(response.features)
      ? response.features
      : [];

    for (const feature of features) {
      const properties = feature && feature.properties
        ? feature.properties
        : {};
      const trip = properties.trip || {};
      const gtfs = trip.gtfs || {};

      const registrationNumber = String(
        trip.vehicle_registration_number == null
          ? ""
          : trip.vehicle_registration_number
      );
      const expectedType = CHRISTMAS_VEHICLES[registrationNumber];
      const agency = String(
        trip.agency_name && trip.agency_name.real || ""
      ).trim();
      const vehicleType = String(
        trip.vehicle_type && trip.vehicle_type.description_cs || ""
      ).trim();
      const tripId = String(gtfs.trip_id || "").trim();

      // Match all three identifiers to avoid collisions with other operators.
      if (
        expectedType &&
        agency === "DP PRAHA" &&
        vehicleType === expectedType &&
        tripId
      ) {
        byTripId[tripId] = {
          registrationNumber,
          vehicleType
        };
      }
    }

    if (features.length < CHRISTMAS_VEHICLE_PAGE_SIZE) break;
  }

  return byTripId;
}

async function getChristmasVehicleTripMap() {
  const cached = readChristmasVehicleCache();
  const cacheAge = cached && cached.updatedAt
    ? Date.now() - new Date(cached.updatedAt).getTime()
    : Infinity;

  if (
    cached &&
    Number.isFinite(cacheAge) &&
    cacheAge >= 0 &&
    cacheAge < CHRISTMAS_VEHICLE_CACHE_MINUTES * 60 * 1000
  ) {
    return cached.byTripId;
  }

  try {
    const byTripId = await fetchChristmasVehicleTripMap();
    saveChristmasVehicleCache(byTripId);
    return byTripId;
  } catch (e) {
    console.warn("Načtení vánočních vozidel selhalo: " + e);

    // A short-lived fallback avoids losing the indicator during a brief
    // API outage, without trusting old vehicle positions for too long.
    if (
      cached &&
      Number.isFinite(cacheAge) &&
      cacheAge >= 0 &&
      cacheAge < CHRISTMAS_VEHICLE_CACHE_FALLBACK_MINUTES * 60 * 1000
    ) {
      return cached.byTripId;
    }

    return {};
  }
}

async function annotateChristmasDepartures(departures) {
  const list = Array.isArray(departures) ? departures : [];
  if (list.length === 0) return;

  const tripMap = await getChristmasVehicleTripMap();

  for (const dep of list) {
    const tripId = String(dep && dep.trip && dep.trip.id || "").trim();
    const match = tripId ? tripMap[tripId] : null;

    dep.is_christmas_vehicle = !!match;
    if (match) {
      dep.christmas_vehicle_registration_number =
        match.registrationNumber;
    }
  }
}

function addChristmasIndicator(container, size) {
  const symbol = SFSymbol.named("tree.fill");
  if (!symbol) return;

  const image = container.addImage(symbol.image);
  image.imageSize = new Size(size, size);
  image.tintColor = (ACTIVE_COLORS || COLORS).textSecondary;
}

function getChristmasIndicatorHtml() {
  return '<svg class="christmas-indicator" viewBox="0 0 12 14" aria-label="Vánoční vozidlo" role="img">' +
    '<path fill="currentColor" d="M6 0 2.1 5h2L1.7 8.5h2.1L1 12h10l-2.8-3.5h2.1L7.9 5h2L6 0Zm-.7 12.1h1.4V14H5.3v-1.9Z"/>' +
    '</svg>';
}

//////////////////////////////
// --- ROUTE COLORS ---
//////////////////////////////

function getBadgeBackgroundColor(dep) {
  switch (dep.route.type) {
    case 1:
      switch (dep.route.short_name) {
        case "A": return (ACTIVE_COLORS || COLORS).badgeMetroA;
        case "B": return (ACTIVE_COLORS || COLORS).badgeMetroB;
        case "C": return (ACTIVE_COLORS || COLORS).badgeMetroC;
        default: return (ACTIVE_COLORS || COLORS).badgeBus;
      }

    case 0:
      return (ACTIVE_COLORS || COLORS).badgeTram;

    default:
      return (ACTIVE_COLORS || COLORS).badgeBus;
  }
}

//////////////////////////////
// --- DATE HELPERS ---
//////////////////////////////

function ensureP(id) {
  const value = String(id || "");

  return value.endsWith("P")
    ? value
    : value + "P";
}

function fmtClock(date) {
  const hh = date.getHours().toString().padStart(2, "0");
  const mm = date.getMinutes().toString().padStart(2, "0");

  return hh + ":" + mm;
}

function getDepartureDate(dep) {
  const timestamp = dep && dep.departure_timestamp
    ? dep.departure_timestamp
    : {};

  const value =
    timestamp.predicted ||
    timestamp.scheduled;

  if (!value) return null;

  const date = new Date(value);

  return Number.isFinite(date.getTime())
    ? date
    : null;
}

//////////////////////////////
// --- WIDGET ---
//////////////////////////////

async function createWidget(apiResponse, distanceMap, gpsAccuracy) {
  const departures = apiResponse.departures || [];
  const stops = apiResponse.stops || [];

  const stopDataMap = {};

  stops.forEach(stop => {
    if (!stop || !stop.stop_id) return;

    const id = String(stop.stop_id);

    const baseId = id.endsWith("P")
      ? id.slice(0, -1)
      : id;

    const shared = {
      name: stop.stop_name || "",
      distance: distanceMap[baseId]
    };

    stopDataMap[baseId] = shared;
    stopDataMap[baseId + "P"] = shared;
  });

  const widget = new ListWidget();

  const palette = ACTIVE_COLORS || COLORS;
  const isAccessoryWidget =
    config.runsInAccessoryWidget === true ||
    config.widgetFamily === "accessoryCircular" ||
    config.widgetFamily === "accessoryRectangular";
  const isAccessoryCircular =
    config.widgetFamily === "accessoryCircular";
  const isAccessoryRectangular =
    config.widgetFamily === "accessoryRectangular";

  widget.backgroundColor = (ACTIVE_COLORS || COLORS).background;

  // The rectangular Lock Screen tile draws its own rounded panel.
  // Remove Scriptable's full-size accessory backdrop so square corners
  // cannot remain visible behind that panel.
  if (isAccessoryRectangular) {
    widget.backgroundColor = Color.clear();
    widget.addAccessoryWidgetBackground = false;
    widget.setPadding(0, 0, 0, 0);
  } else if (isAccessoryWidget) {
    // Keep the adaptive system background for the circular accessory tile.
    widget.addAccessoryWidgetBackground = true;
    widget.setPadding(0, 0, 0, 0);
  } else {
    // Tight top inset; the heading and controls share one balanced row.
    widget.setPadding(config.widgetFamily === "small" ? 20 : 4, config.widgetFamily === "small" ? 10 : 16, config.widgetFamily === "small" ? 22 : (config.widgetFamily === "large" ? 16 : 12), config.widgetFamily === "small" ? 10 : 16);
  }

  const detailUrl = getWidgetActionUrl("details");
  const settingsUrl = getWidgetActionUrl("settings");
  const isSmallWidget = config.widgetFamily === "small";

  // Tapping the widget body opens the scrollable departure list.
  widget.url = detailUrl;

  if (!isAccessoryWidget) {
    // Use a real fixed spacer: Scriptable can visually ignore extra top padding
    // in small widgets, while a spacer moves the complete content block down.
    if (isSmallWidget) {
      // Move the small-widget title and all three departures down together.
      widget.addSpacer(16);
    } else if (config.widgetFamily === "medium" || config.widgetFamily === "large") {
      // Match the top inset of the medium and large widget headers.
      widget.addSpacer(8);
    }

    // Title and controls share one compact, aligned header row.
    const refreshHeader = widget.addStack();
    refreshHeader.layoutHorizontally();
    refreshHeader.centerAlignContent();
    const headerTitle = refreshHeader.addText(tr("Nejbližší odjezdy", "Next departures"));
    headerTitle.font = Font.boldSystemFont(isSmallWidget ? 11 : 12);
    headerTitle.textColor = (ACTIVE_COLORS || COLORS).textSecondary;

    refreshHeader.addSpacer();

    if (isSmallWidget) {
      const refreshIcon = SFSymbol.named("arrow.clockwise").image;
      const refreshLink = refreshHeader.addImage(refreshIcon);
      refreshLink.imageSize = new Size(13, 13);
      refreshLink.tintColor = (ACTIVE_COLORS || COLORS).textSecondary;
      refreshLink.url = getWidgetActionUrl("refresh");
      refreshHeader.addSpacer(10);
    } else if (typeof refreshHeader.addRefreshButton === "function") {
      refreshHeader.addRefreshButton("Refresh");
      refreshHeader.addSpacer(10);
    } else {
      refreshHeader.addSpacer(10);
    }

    const settingsIcon = SFSymbol.named("gearshape.fill").image;
    const settingsLink = refreshHeader.addImage(settingsIcon);
    settingsLink.imageSize = new Size(13, 13);
    settingsLink.tintColor = (ACTIVE_COLORS || COLORS).textSecondary;
    settingsLink.url = settingsUrl;
  }

  // Refresh request.

  if (
    config.runsInWidget &&
    typeof args !== "undefined" &&
    args.widgetParameter
  ) {
    const minutes = parseInt(args.widgetParameter, 10);

    if (!isNaN(minutes) && minutes > 0) {
      widget.refreshAfterDate = new Date(
        Date.now() + minutes * 60 * 1000
      );
    }

  } else if (config.runsInWidget) {
    widget.refreshAfterDate = new Date(
      Date.now() + DEFAULT_REFRESH_MINUTES * 60 * 1000
    );
  }

  if (!isAccessoryWidget) {
    widget.addSpacer(isSmallWidget ? 2 : (config.widgetFamily === "large" || config.widgetFamily === "medium" ? 0 : 4));
  }

  // Deduplicate trips by closest physical stop.

  const getDist = stopId => {
    const id = String(stopId || "");

    const baseId = id.endsWith("P")
      ? id.slice(0, -1)
      : id;

    const d = distanceMap[baseId];

    return typeof d === "number" ? d : Infinity;
  };

  const uniqueByTrip = new Map();

  departures.forEach((dep, index) => {
    if (!dep || !dep.stop || !dep.stop.id) return;

    const tripId = dep.trip && dep.trip.id != null
      ? String(dep.trip.id)
      : "fallback-" + index;

    const current = uniqueByTrip.get(tripId);

    if (
      !current ||
      getDist(dep.stop.id) < getDist(current.stop.id)
    ) {
      uniqueByTrip.set(tripId, dep);
    }
  });

  const dedup = Array.from(uniqueByTrip.values());

  // Timetable grouped by route and platform.

  const timetable = {};

  for (const dep of dedup) {
    const routeName =
      dep.route && dep.route.short_name
        ? String(dep.route.short_name)
        : "?";

    const platformKey = ensureP(dep.stop.id);
    const departureTime = getDepartureDate(dep);

    if (!departureTime) continue;

    const key = routeName + "|" + platformKey;

    if (!timetable[key]) {
      timetable[key] = [];
    }

    timetable[key].push({
      time: departureTime,
      isAC: !!(dep.trip && dep.trip.is_air_conditioned)
    });
  }

  Object.keys(timetable).forEach(key => {
    timetable[key].sort((a, b) => a.time - b.time);
  });

  // Catchability.

  const now = new Date();

  const catchable = dedup.filter(dep => {
    const predicted = getDepartureDate(dep);

    if (!predicted || !dep.stop || !dep.stop.id) {
      return false;
    }

    const baseId = ensureP(dep.stop.id).slice(0, -1);
    const distance = distanceMap[baseId];

    if (typeof distance !== "number") return true;

    const secondsUntil = (predicted - now) / 1000;
    const walkingSeconds =
      distance / AVERAGE_WALKING_SPEED_MPS;

    let required =
      distance < IGNORE_WALKING_TIME_ROUNDING_UNDER_METERS
        ? walkingSeconds
        : Math.ceil(walkingSeconds / 60) * 60;

    const buffer =
      dep.route && dep.route.type === 1
        ? WALKING_TIME_BUFFER_MINUTES_METRO * 60
        : WALKING_TIME_BUFFER_MINUTES_DEFAULT * 60;

    required += buffer;

    return secondsUntil >= required;
  });

  // Global departure stream.

  const stream = catchable
    .map(dep => ({
      dep: dep,
      stopIdP: ensureP(dep.stop.id),
      predicted: getDepartureDate(dep)
    }))
    .sort((a, b) => {
      const delta = a.predicted - b.predicted;

      if (delta !== 0) return delta;

      const da = getDist(a.stopIdP);
      const db = getDist(b.stopIdP);

      if (da !== db) return da - db;

      const routeA = String(a.dep.route.short_name || "");
      const routeB = String(b.dep.route.short_name || "");

      return routeA.localeCompare(routeB);
    });

  // Dynamic row count.

  const previewRows = stream.slice(0, MAX_PREVIEW_ROWS);

  const previewBuckets = new Map();

  for (const item of previewRows) {
    if (!previewBuckets.has(item.stopIdP)) {
      previewBuckets.set(item.stopIdP, []);
    }

    previewBuckets.get(item.stopIdP).push(item);
  }

  const platformCount = previewBuckets.size;

  let totalRows;

  if (platformCount === 1) totalRows = 11;
  else if (platformCount === 2) totalRows = 10;
  else if (platformCount === 3) totalRows = 9;
  else if (platformCount === 4) totalRows = 8;
  else totalRows = 7;

  // Resolve next stops only for departures that can actually be displayed.
  // The existing 24-hour cache avoids repeating successful Golemio lookups.
  const nextStopLimit = isAccessoryWidget
    ? 0
    : (isSmallWidget || config.widgetFamily === "medium" ? 3 : totalRows);
  const itemsNeedingDirection = stream.slice(0, nextStopLimit);

  const nextStops = await mapWithConcurrency(
    itemsNeedingDirection,
    4,
    async item => {
      const dep = item.dep || {};
      const stop = dep.stop || {};
      const stopId = String(stop.id || "");
      const baseId = stopId.endsWith("P") ? stopId.slice(0, -1) : stopId;
      const stopInfo = stopDataMap[baseId] || stopDataMap[stopId] || {};
      const originName = stopInfo.name || stop.name || "";
      if (!originName) return null;
      const result = await getNextStopFromTrip(dep, originName, stop.id);
      return result ? result.stopName : null;
    }
  );

  itemsNeedingDirection.forEach((item, index) => {
    item.nextStopName = nextStops[index] || null;
  });

  const picked = stream.slice(0, totalRows);

  // Group by physical stop and, when available, the next stop in the trip.
  const buckets = new Map();

  for (const item of picked) {
    const stopIdP = item.stopIdP;
    const platformCode = item.dep && item.dep.stop
      ? String(item.dep.stop.platform_code || "")
      : "";
    const directionKey = item.nextStopName
      ? normalizeStopName(item.nextStopName)
      : "__platform__" + platformCode;
    const groupKey = stopIdP + "|" + directionKey;

    if (!buckets.has(groupKey)) {
      buckets.set(groupKey, {
        stopIdP,
        nextStopName: item.nextStopName || null,
        items: []
      });
    }

    buckets.get(groupKey).items.push(item);
  }

  // Closest stop first; retain chronological order within each direction.
  const platformOrder = Array.from(buckets.values())
    .map(group => {
      const baseId = group.stopIdP.slice(0, -1);
      const info = stopDataMap[baseId] || stopDataMap[group.stopIdP] || {};
      return {
        ...group,
        distance: typeof info.distance === "number"
          ? info.distance
          : getDist(group.stopIdP)
      };
    })
    .sort((a, b) => {
      if (a.distance !== b.distance) return a.distance - b.distance;
      return (a.items[0].predicted || 0) - (b.items[0].predicted || 0);
    });

  // ============================
  // RENDER: LOCK SCREEN RECTANGULAR
  // ============================

  if (isAccessoryRectangular) {
    // Three compact rows with live delay and vehicle feature indicators.
    const accessoryItems = stream.slice(0, 3);

    if (accessoryItems.length === 0) {
      const empty = widget.addText(tr("Žádné odjezdy", "No departures"));
      empty.font = Font.mediumSystemFont(12);
      empty.centerAlignText();
    } else {
      const content = widget.addStack();
      content.layoutVertically();
      content.spacing = 2;
      // Inset rounded panel: soften the rectangular tile and keep text away
      // from its left and right edges.
      content.cornerRadius = 13;
      content.backgroundColor = new Color("#FFFFFF", 0.10);
      content.setPadding(3, 8, 3, 8);

      for (const item of accessoryItems) {
        const dep = item.dep;
        const route = dep.route || {};
        const trip = dep.trip || {};
        const routeName = String(route.short_name || "?");
        const predicted = item.predicted || getDepartureDate(dep) || now;
        const scheduledValue =
          dep.departure_timestamp && dep.departure_timestamp.scheduled;
        const scheduled = scheduledValue ? new Date(scheduledValue) : null;

        const delaySeconds =
          scheduled && Number.isFinite(scheduled.getTime())
            ? Math.max(0, (predicted - scheduled) / 1000)
            : 0;
        const delayMinutes = Math.round(delaySeconds / 60);
        const isDelayed = delaySeconds > 59 && delayMinutes > 0;

        const minutesUntil = Math.max(
          0,
          Math.floor((predicted - now) / 60000)
        );
        const timeLabel = minutesUntil > 10
          ? fmtClock(predicted)
          : (minutesUntil <= 0 ? tr("teď", "now") : minutesUntil + "m");

        const row = content.addStack();
        row.layoutHorizontally();
        row.centerAlignContent();
        row.spacing = 5;

        const routeBadge = row.addStack();
        routeBadge.size = new Size(29, 0);
        routeBadge.centerAlignContent();
        routeBadge.backgroundColor = getBadgeBackgroundColor(dep);
        routeBadge.cornerRadius = 5;
        routeBadge.setPadding(2, 2, 2, 2);

        const routeText = routeBadge.addText(routeName);
        routeText.font = Font.boldSystemFont(10);
        routeText.textColor = new Color("#FFFFFF");
        routeText.lineLimit = 1;

        const destination = row.addText(
          String(trip.headsign || tr("Neznámý směr", "Unknown direction"))
        );
        destination.font = Font.mediumSystemFont(10);
        destination.lineLimit = 1;
        destination.minimumScaleFactor = 0.7;

        if (trip.is_wheelchair_accessible) {
          const wheelchair = row.addText("♿︎");
          wheelchair.font = Font.systemFont(10);
          wheelchair.textColor = (ACTIVE_COLORS || COLORS).wheelchairBlue;
        }

        if (trip.is_air_conditioned) {
          const air = row.addText("❄︎");
          air.font = Font.systemFont(10);
          air.textColor = (ACTIVE_COLORS || COLORS).acBlue;
        }

        row.addSpacer();

        if (isDelayed) {
          const delay = row.addText("+" + delayMinutes);
          delay.font = Font.semiboldSystemFont(9);
          delay.textColor = (ACTIVE_COLORS || COLORS).delayed;
        }

        const time = row.addText(timeLabel);
        time.font = Font.semiboldSystemFont(11);
        time.lineLimit = 1;
        time.minimumScaleFactor = 0.8;
      }
    }

  // ============================
  // RENDER: LOCK SCREEN CIRCULAR
  // ============================

  } else if (isAccessoryCircular) {
    // The circular Lock Screen tile is intentionally minimal:
    // two catchable departures, each shown as route + remaining time.
    // Destination names do not fit reliably in this very small circular area.
    const accessoryItems = stream.slice(0, 2);

    if (accessoryItems.length === 0) {
      const empty = widget.addText("—");
      empty.font = Font.semiboldSystemFont(15);
      empty.centerAlignText();
    } else {
      const content = widget.addStack();
      content.layoutVertically();
      content.centerAlignContent();
      content.spacing = 2;

      for (const item of accessoryItems) {
        const dep = item.dep;
        const routeName = String(
          dep.route && dep.route.short_name || "?"
        );
        const minutesUntil = Math.max(
          0,
          Math.floor((item.predicted - now) / 60000)
        );
        const timeLabel = minutesUntil > 10
          ? fmtClock(item.predicted)
          : minutesUntil + "m";

        const line = content.addText(routeName + " · " + timeLabel);
        line.font = Font.semiboldSystemFont(12);
        line.lineLimit = 1;
        line.centerAlignText();
      }
    }

  // ============================
  // RENDER: NO DEPARTURES
  // ============================

  } else if (platformOrder.length === 0) {
    widget.addSpacer();

    const label = widget.addText(
      tr("Žádné dosažitelné odjezdy.", "No reachable departures.")
    );

    label.font = Font.mediumSystemFont(12);
    label.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
    label.centerAlignText();

    widget.addSpacer();

  // ============================
  // RENDER: MEDIUM
  // ============================

  } else if (config.widgetFamily === "small") {

    // Three nearest catchable departures, using the full tile height.
    const smallItems = stream.slice(0, 3);
    widget.addSpacer(8);

    if (smallItems.length === 0) {
      const empty = widget.addText(tr("Žádné odjezdy", "No departures"));
      empty.font = Font.mediumSystemFont(11);
      empty.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
      empty.centerAlignText();
    } else {
      for (const item of smallItems) {
        renderSmallDepartureRow(widget, item, now);
        // Slightly tighter row spacing makes room for the centered footer
        // after the header and departures have been moved down.
        widget.addSpacer(4);
      }
    }

    // Push version and update time to the bottom edge.
    widget.addSpacer();

  } else if (config.widgetFamily === "medium") {

    // One column with 3 nearest departures.
    // Full destination and stop name.
    // Departure time always on the right.

    const mediumItems = stream.slice(0, 3);

    widget.addSpacer(2);

    for (const item of mediumItems) {
      renderMediumDepartureRow(
        widget,
        item,
        stopDataMap,
        now
      );

      widget.addSpacer(4);
    }

  // ============================
  // RENDER: LARGE
  // ============================

  } else {

    // Original Large layout preserved.

    const platformsToShow = platformOrder.slice(
      0,
      MAX_PLATFORM
    );

    let emitted = 0;

    // Do not add a flexible spacer above the first platform:
    // keep the large-widget header aligned with the medium widget header.
    for (const group of platformsToShow) {
      if (emitted >= totalRows) break;

      const stopIdP = group.stopIdP;
      const items = group.items || [];
      const nextStopName = group.nextStopName;

      const baseId = stopIdP.slice(0, -1);

      const info =
        stopDataMap[baseId] ||
        stopDataMap[stopIdP] ||
        {};

      const stopName =
        info.name ||
        (
          items[0] &&
          items[0].dep &&
          items[0].dep.stop
            ? items[0].dep.stop.name
            : ""
        );

      const platformCode =
        (
          items[0] &&
          items[0].dep &&
          items[0].dep.stop
            ? items[0].dep.stop.platform_code || ""
            : ""
        );

      renderHeader(
        widget,
        stopName,
        platformCode,
        info.distance,
        nextStopName
      );

      widget.addSpacer(0);

      for (const item of items) {
        if (emitted >= totalRows) break;

        renderDepartureRow(
          widget,
          item.dep,
          timetable,
          now,
          false
        );

        emitted++;
        // Slightly tighter row spacing reserves enough height for the footer.
        widget.addSpacer(2);
      }

      widget.addSpacer();
    }
  }

  // Accessory widgets have no footer: every available pixel is reserved
  // for the two departure rows.
  if (isAccessoryWidget) {
    return widget;
  }

  // Footer.

  const footer = widget.addStack();

  footer.layoutHorizontally();
  footer.centerAlignContent();

  // Center the compact footer in the small widget; keep the original
  // right-aligned footer layout for medium and large widgets.
  if (isSmallWidget) {
    footer.addSpacer();
  } else {
    const leftFooter = footer.addStack();
    leftFooter.centerAlignContent();
    footer.addSpacer();
    footer.addSpacer();
  }

  const rightFooter = footer.addStack();

  rightFooter.layoutHorizontally();
  rightFooter.centerAlignContent();

  // Keep the small-widget footer compact so the full time remains visible.
  if (
    !isSmallWidget &&
    typeof gpsAccuracy === "number" &&
    Number.isFinite(gpsAccuracy)
  ) {
    const accuracy = rightFooter.addText(
      "GPS: ±" + Math.round(gpsAccuracy) + "m"
    );

    accuracy.font = Font.systemFont(9);
    accuracy.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
    accuracy.textOpacity = 0.8;

    rightFooter.addSpacer(6);
  }

  const time = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

  const version = rightFooter.addText(
    isSmallWidget
      ? "v" + WIDGET_VERSION + " • " + time
      : "• v" + WIDGET_VERSION + " • " + time
  );

  version.font = Font.systemFont(isSmallWidget ? 8 : 9);
  version.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
  version.textOpacity = 0.8;

  if (isSmallWidget) {
    footer.addSpacer();
  }

  return widget;
}

//////////////////////////////
// --- SMALL DEPARTURE ROW ---

function renderSmallDepartureRow(widget, item, now) {
  const dep = item.dep;
  const route = dep.route || {};
  const trip = dep.trip || {};
  const stop = dep.stop || {};
  const predicted = item.predicted || getDepartureDate(dep) || now;
  const scheduled = dep.departure_timestamp && dep.departure_timestamp.scheduled
    ? new Date(dep.departure_timestamp.scheduled)
    : null;

  const row = widget.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  // Reclaim a little horizontal room without changing the compact badge style.
  row.spacing = 4;

  const badge = row.addStack();
  badge.size = new Size(30, 25);
  badge.centerAlignContent();
  badge.backgroundColor = getBadgeBackgroundColor(dep);
  badge.cornerRadius = 7;
  badge.setPadding(2, 2, 2, 2);

  const line = badge.addText(String(route.short_name || "?"));
  line.font = Font.heavySystemFont(11);
  line.textColor = new Color("#FFFFFF");
  line.lineLimit = 1;

  const middle = row.addStack();
  middle.layoutVertically();
  middle.spacing = 3;

  const destinationLine = middle.addStack();
  destinationLine.layoutHorizontally();
  destinationLine.centerAlignContent();
  destinationLine.spacing = 4;

  const destination = destinationLine.addText(
    String(trip.headsign || tr("Neznámý směr", "Unknown direction"))
  );
  destination.font = Font.semiboldSystemFont(12);
  destination.textColor = (ACTIVE_COLORS || COLORS).textPrimary;
  destination.lineLimit = 1;
  // Allow long destinations to shrink slightly before Scriptable truncates them.
  destination.minimumScaleFactor = 0.82;

  const indicators = destinationLine.addStack();
  indicators.layoutHorizontally();
  indicators.centerAlignContent();
  indicators.spacing = 3;

  let isDelayed = false;
  let delayMinutes = 0;

  if (scheduled && Number.isFinite(scheduled.getTime())) {
    const delaySeconds = Math.max(0, (predicted - scheduled) / 1000);
    isDelayed = delaySeconds > 59;
    delayMinutes = Math.round(delaySeconds / 60);
  }

  if (isDelayed && delayMinutes > 0) {
    const delay = indicators.addText("+" + delayMinutes);
    delay.font = Font.semiboldSystemFont(9);
    delay.textColor = (ACTIVE_COLORS || COLORS).delayed;
  }

  if (trip.is_wheelchair_accessible) {
    const wheelchair = indicators.addText("♿︎");
    wheelchair.font = Font.systemFont(11);
    wheelchair.textColor = (ACTIVE_COLORS || COLORS).wheelchairBlue;
  }

  if (trip.is_air_conditioned) {
    const air = indicators.addText("❄︎");
    air.font = Font.systemFont(10);
    air.textColor = (ACTIVE_COLORS || COLORS).acBlue;
  }

  if (dep.is_christmas_vehicle) {
    addChristmasIndicator(indicators, 10);
  }

  const originName = String(stop.name || "");
  const directionLabel = item.nextStopName
    ? originName + " → " + item.nextStopName
    : originName;
  const stopName = middle.addText(directionLabel);
  stopName.font = Font.systemFont(10.5);
  stopName.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
  stopName.lineLimit = 1;
  stopName.minimumScaleFactor = 0.82;

  row.addSpacer();

  const minutesUntil = Math.floor((predicted - now) / 60000);
  const timeColor = minutesUntil <= 2
    ? (ACTIVE_COLORS || COLORS).imminent
    : (isDelayed ? (ACTIVE_COLORS || COLORS).delayed : (ACTIVE_COLORS || COLORS).onTime);

  const time = row.addText(minutesUntil > 10 ? fmtClock(predicted) : String(minutesUntil) + "′");
  time.font = Font.boldSystemFont(14);
  time.textColor = timeColor;
  time.rightAlignText();
  time.lineLimit = 1;
}

//////////////////////////////
// --- MEDIUM DEPARTURE ROW ---
//////////////////////////////

function renderMediumDepartureRow(
  widget,
  item,
  stopDataMap,
  now
) {
  const dep = item.dep;

  const route = dep.route || {};
  const trip = dep.trip || {};
  const stop = dep.stop || {};

  const routeName = String(route.short_name || "?");
  const predicted = item.predicted || getDepartureDate(dep) || now;
  const timestamp = dep.departure_timestamp || {};
  const scheduled = timestamp.scheduled ? new Date(timestamp.scheduled) : null;

  const row = widget.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  row.spacing = 7;

  // Route badge – same colors and visual treatment as the large widget.
  const badgeWrap = row.addStack();
  const badge = badgeWrap.addStack();
  badge.size = new Size(42, 0);
  badge.centerAlignContent();
  badge.setPadding(3, 4, 3, 4);
  badge.backgroundColor = getBadgeBackgroundColor(dep);
  badge.cornerRadius = 8;

  const line = badge.addText(routeName);
  line.font = Font.heavySystemFont(12);
  line.textColor = new Color("#FFFFFF");
  line.lineLimit = 1;

  // Red separator, matching the large widget.
  const divider = row.addStack();
  divider.backgroundColor = (ACTIVE_COLORS || COLORS).imminent;
  divider.size = new Size(1.5, 30);
  divider.cornerRadius = 1;

  // Destination and indicators.
  const middle = row.addStack();
  middle.layoutVertically();
  middle.spacing = 2;

  const destinationLine = middle.addStack();
  destinationLine.layoutHorizontally();
  destinationLine.centerAlignContent();
  destinationLine.spacing = 4;

  const destination = destinationLine.addText(trip.headsign || tr("Neznámý směr", "Unknown direction"));
  destination.font = Font.semiboldSystemFont(12);
  destination.textColor = (ACTIVE_COLORS || COLORS).textPrimary;
  destination.lineLimit = 1;

  const indicators = destinationLine.addStack();
  indicators.layoutHorizontally();
  indicators.centerAlignContent();
  indicators.spacing = 3;

  if (scheduled && Number.isFinite(scheduled.getTime())) {
    const delaySeconds = Math.max(0, (predicted - scheduled) / 1000);
    const delayMinutes = Math.round(delaySeconds / 60);

    if (delaySeconds > 59 && delayMinutes > 0) {
      const delay = indicators.addText("+" + delayMinutes);
      delay.font = Font.systemFont(10);
      delay.textColor = (ACTIVE_COLORS || COLORS).delayed;
    }
  }

  if (trip.is_wheelchair_accessible) {
    const wheelchair = indicators.addText("♿︎");
    wheelchair.font = Font.systemFont(14);
    wheelchair.textColor = (ACTIVE_COLORS || COLORS).wheelchairBlue;
  }

  if (trip.is_air_conditioned) {
    const air = indicators.addText("❄︎");
    air.font = Font.systemFont(12);
    air.textColor = (ACTIVE_COLORS || COLORS).acBlue;
  }

  if (dep.is_christmas_vehicle) {
    addChristmasIndicator(indicators, 12);
  }

  const stopId = String(stop.id || "");
  const baseId = stopId.endsWith("P") ? stopId.slice(0, -1) : stopId;
  const info = stopDataMap[baseId] || stopDataMap[stopId] || {};
  const stopName = info.name || stop.name || "";
  const platform = stop.platform_code || "";

  const subtitleText = item.nextStopName
    ? stopName + " → " + item.nextStopName
    : stopName + (platform ? " · " + platform : "");
  const subtitle = middle.addText(subtitleText);
  subtitle.font = Font.systemFont(9);
  subtitle.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
  subtitle.lineLimit = 1;

  // Departure time on the right.
  row.addSpacer();

  const minutesUntil = Math.floor((predicted - now) / 60000);
  const isDelayed = scheduled && Number.isFinite(scheduled.getTime())
    ? (predicted - scheduled) / 1000 > 59
    : false;

  const timeColor = minutesUntil <= 2
    ? (ACTIVE_COLORS || COLORS).imminent
    : (isDelayed ? (ACTIVE_COLORS || COLORS).delayed : (ACTIVE_COLORS || COLORS).onTime);

  const timeLabel = row.addText(
    minutesUntil > 10 ? fmtClock(predicted) : String(minutesUntil) + "′"
  );
  timeLabel.font = Font.boldSystemFont(15);
  timeLabel.textColor = timeColor;
  timeLabel.lineLimit = 1;
  timeLabel.rightAlignText();
}

//////////////////////////////
// --- PLATFORM BLOCK ---
//////////////////////////////

function renderPlatformBlock(
  widget,
  stopIdP,
  items,
  stopDataMap,
  timetable,
  now,
  isSimplified
) {
  const baseId = stopIdP.slice(0, -1);

  const info =
    stopDataMap[baseId] ||
    stopDataMap[stopIdP] ||
    {};

  const stopName =
    info.name ||
    (
      items[0] &&
      items[0].dep &&
      items[0].dep.stop
        ? items[0].dep.stop.name
        : ""
    );

  const platformCode =
    (
      items[0] &&
      items[0].dep &&
      items[0].dep.stop
        ? items[0].dep.stop.platform_code || ""
        : ""
    );

  renderHeader(
    widget,
    stopName,
    platformCode,
    info.distance
  );

  widget.addSpacer(5);

  for (const item of items) {
    renderDepartureRow(
      widget,
      item.dep,
      timetable,
      now,
      isSimplified
    );

    widget.addSpacer(4);
  }
}

//////////////////////////////
// --- HEADER ---
//////////////////////////////

function renderHeader(
  widget,
  stopName,
  platformCode,
  distance,
  nextStopName
) {
  let walkLabel;

  if (typeof distance !== "number") {
    walkLabel = tr("• vzdálenost n/a", "• distance n/a");

  } else if (distance < 30) {
    walkLabel = tr("• v blízkosti", "• nearby");

  } else {
    const walkingSeconds =
      distance / AVERAGE_WALKING_SPEED_MPS;

    const roundedWalking =
      distance >= IGNORE_WALKING_TIME_ROUNDING_UNDER_METERS
        ? Math.ceil(walkingSeconds / 60)
        : Math.max(1, Math.round(walkingSeconds / 60));

    walkLabel = "• " + roundedWalking + tr(" min pěšky", " min walk");
  }

  const header = widget.addStack();

  header.layoutHorizontally();
  header.centerAlignContent();

  const left = header.addStack();

  const headerTitle = nextStopName
    ? String(stopName || "Zastávka") + " → " + String(nextStopName)
    : (platformCode
        ? String(stopName || "Zastávka") + " — " + String(platformCode)
        : String(stopName || "Zastávka"));
  const title = left.addText(headerTitle);

  title.font = Font.boldSystemFont(13);
  title.textColor = (ACTIVE_COLORS || COLORS).textPrimary;
  title.lineLimit = 1;

  header.addSpacer(6);

  const walk = header.addText(walkLabel);

  walk.font = Font.systemFont(10);
  walk.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
}

//////////////////////////////
// --- DEPARTURE ROW ---
//////////////////////////////

function renderDepartureRow(
  widget,
  dep,
  timetable,
  now,
  isSimplified
) {
  const route = dep.route || {};
  const trip = dep.trip || {};
  const stop = dep.stop || {};

  const routeName =
    route.short_name != null
      ? String(route.short_name)
      : "?";

  const predicted = getDepartureDate(dep) || now;

  const row = widget.addStack();

  row.layoutHorizontally();
  row.centerAlignContent();
  row.spacing = 8;

  // Route badge.

  const badgeWrap = row.addStack();
  const badge = badgeWrap.addStack();

  badge.size = new Size(52, 0);
  badge.centerAlignContent();
  badge.setPadding(2, 6, 2, 6);
  badge.backgroundColor = getBadgeBackgroundColor(dep);
  badge.cornerRadius = 10;

  const lineText = badge.addText(routeName);

  lineText.font = Font.heavySystemFont(13);
  lineText.textColor = new Color("#FFFFFF");
  lineText.lineLimit = 1;

  // Slim divider.

  const divider = row.addStack();

  divider.backgroundColor = (ACTIVE_COLORS || COLORS).imminent;
  divider.size = new Size(1.5, 22);
  divider.cornerRadius = 1;

  // Middle section.

  const middle = row.addStack();

  middle.layoutHorizontally();
  middle.centerAlignContent();
  middle.spacing = 6;

  const headsign = middle.addText(
    trip.headsign || ""
  );

  headsign.font = Font.semiboldSystemFont(13);
  headsign.textColor = (ACTIVE_COLORS || COLORS).textPrimary;
  headsign.lineLimit = 1;

  // Indicators.

  if (!isSimplified) {
    const indicators = middle.addStack();

    indicators.layoutHorizontally();
    indicators.centerAlignContent();
    indicators.spacing = 4;

    const timestamp = dep.departure_timestamp || {};

    const scheduled = timestamp.scheduled
      ? new Date(timestamp.scheduled)
      : null;

    let isDelayed = false;
    let delayMinutes = 0;

    if (scheduled && Number.isFinite(scheduled.getTime())) {
      const delaySeconds = Math.max(
        0,
        (predicted - scheduled) / 1000
      );

      isDelayed = delaySeconds > 59;
      delayMinutes = Math.round(delaySeconds / 60);
    }

    if (isDelayed && delayMinutes > 0) {
      const delay = indicators.addText(
        "+" + delayMinutes
      );

      delay.font = Font.systemFont(10);
      delay.textColor = (ACTIVE_COLORS || COLORS).delayed;
    }

    if (trip.is_wheelchair_accessible) {
      const wheelchair = indicators.addText("♿︎");

      wheelchair.font = Font.systemFont(14);
      wheelchair.textColor = (ACTIVE_COLORS || COLORS).wheelchairBlue;
    }

    if (trip.is_air_conditioned) {
      const air = indicators.addText("❄︎");

      air.font = Font.systemFont(12);
      air.textColor = (ACTIVE_COLORS || COLORS).acBlue;
    }

    if (dep.is_christmas_vehicle) {
      addChristmasIndicator(indicators, 12);
    }

    indicators.addSpacer(0);

    if (SHOW_NEXT_ARRIVAL_INFO && stop.id) {
      const key =
        routeName + "|" + ensureP(stop.id);

      const arrivals = timetable[key] || [];

      const index = arrivals.findIndex(item =>
        item.time.getTime() === predicted.getTime()
      );

      if (index > -1 && index < arrivals.length - 1) {
        const next = arrivals[index + 1];

        const nextMinutes = Math.floor(
          (next.time - now) / 60000
        );

        const teaser = nextMinutes > 10
          ? "➜ " + fmtClock(next.time)
          : "➜ " + nextMinutes + " min";

        const nextLabel = indicators.addText(teaser);

        nextLabel.font = Font.systemFont(10);
        nextLabel.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
        nextLabel.textOpacity = 0.5;
      }
    }
  }

  row.addSpacer();

  // Right side: departure time.

  const minutesUntil = Math.floor(
    (predicted - now) / 60000
  );

  const right = row.addStack();

  right.layoutHorizontally();
  right.centerAlignContent();
  right.spacing = 4;

  const scheduled =
    dep.departure_timestamp &&
    dep.departure_timestamp.scheduled
      ? new Date(dep.departure_timestamp.scheduled)
      : null;

  let isDelayed = false;

  if (scheduled && Number.isFinite(scheduled.getTime())) {
    const delaySeconds = Math.max(
      0,
      (predicted - scheduled) / 1000
    );

    isDelayed = delaySeconds > 59;
  }

  const timeColor = minutesUntil <= 2
    ? (ACTIVE_COLORS || COLORS).imminent
    : (isDelayed ? (ACTIVE_COLORS || COLORS).delayed : (ACTIVE_COLORS || COLORS).onTime);

  const timeLabel = right.addText(
    minutesUntil > 10
      ? fmtClock(predicted)
      : String(minutesUntil) + "′"
  );

  timeLabel.font = Font.boldSystemFont(16);
  timeLabel.textColor = timeColor;
  timeLabel.rightAlignText();
}

//////////////////////////////
// --- ERROR WIDGET ---
//////////////////////////////

function createErrorWidget(title, message) {
  const widget = new ListWidget();

  if (
    config.runsInAccessoryWidget === true ||
    config.widgetFamily === "accessoryCircular" ||
    config.widgetFamily === "accessoryRectangular"
  ) {
    widget.addAccessoryWidgetBackground = true;
    widget.setPadding(0, 0, 0, 0);
    const indicator = widget.addText("!");
    indicator.font = Font.boldSystemFont(17);
    indicator.centerAlignText();
    return widget;
  }

  widget.backgroundColor = (ACTIVE_COLORS || COLORS).background;
  widget.setPadding(16, 16, 16, 16);

  const heading = widget.addText(
    title || "PID – chyba"
  );

  heading.textColor = (ACTIVE_COLORS || COLORS).imminent;
  heading.font = Font.boldSystemFont(16);
  heading.lineLimit = 2;

  widget.addSpacer(6);

  const body = widget.addText(
    String(message || "Neznámá chyba.")
  );

  body.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
  body.font = Font.systemFont(12);
  body.lineLimit = 8;

  widget.addSpacer();

  const footer = widget.addStack();

  footer.layoutHorizontally();
  footer.addSpacer();

  const version = footer.addText(
    "v" + WIDGET_VERSION
  );

  version.font = Font.systemFont(9);
  version.textColor = (ACTIVE_COLORS || COLORS).textSecondary;
  version.textOpacity = 0.8;

  return widget;
}
