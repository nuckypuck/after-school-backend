// scripts/build-countries.js
// [AI-GENERATED] Country dialling code converter code is written by an LLM.
// One-off converter: downloads Google's libphonenumber metadata (Apache-2.0)
// and writes the parts I need to data/countries.json.
//
// Run with:  npm run build:countries
// Uses only built-in Node features (fetch, fs, RegExp) - no extra packages.
//
// For each country/territory I keep:
//   region         - ISO 3166 two-letter code, e.g. "GB"
//   dialCode       - international calling code, e.g. "44"
//   nationalPrefix - digit(s) dropped when dialling from abroad, e.g. "0" (or null)
//   pattern        - regular expression for a valid national number (without the prefix)

const fs = require("fs");
const path = require("path");

// Pinned to one version so the output is reproducible.
const COMMIT = "befcd5e5539f992e3919d3eb1061ee3b63896b09"; // libphonenumber master, 2026-11-27
const SOURCE_URL = `https://raw.githubusercontent.com/google/libphonenumber/${COMMIT}/resources/PhoneNumberMetadata.xml`;
const OUTPUT = path.join(__dirname, "..", "data", "countries.json");

async function build() {
  console.log(`Downloading ${SOURCE_URL}`);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);

  // Remove XML comments first so text inside them can't be mistaken for data.
  const xml = (await response.text()).replace(/<!--[\s\S]*?-->/g, "");

  const countries = [];
  const territoryRegex = /<territory\b([^>]*)>([\s\S]*?)<\/territory>/g;
  let match;

  while ((match = territoryRegex.exec(xml)) !== null) {
    const attributes = match[1];
    const body = match[2];
    const attr = (name) => {
      const found = attributes.match(new RegExp(`\\b${name}="([^"]*)"`));
      return found ? found[1] : null;
    };

    const region = attr("id");
    if (region === "001") continue; // "001" = non-geographic numbers (satellite etc.), not countries

    const general = body.match(/<generalDesc>[\s\S]*?<nationalNumberPattern>([\s\S]*?)<\/nationalNumberPattern>/);
    if (!general) {
      console.warn(`Skipping ${region}: no number pattern in the metadata`);
      continue;
    }
    const pattern = general[1].replace(/\s+/g, ""); // the XML spreads patterns over several lines

    // Make sure JavaScript can use the pattern exactly as I will on the server and page.
    new RegExp(`^(?:${pattern})$`);

    countries.push({
      region,
      dialCode: attr("countryCode"),
      nationalPrefix: attr("nationalPrefix"),
      pattern,
    });
  }

  countries.sort((a, b) => a.region.localeCompare(b.region));

  const output = {
    source: "Google libphonenumber - resources/PhoneNumberMetadata.xml",
    sourceUrl: SOURCE_URL,
    licence: "Apache License 2.0 (see data/LICENSE-libphonenumber.txt)",
    changes: "Converted from XML to JSON and reduced to region, dial code, national prefix and general number pattern; non-geographic entries (001) removed.",
    generated: new Date().toISOString(),
    count: countries.length,
    countries,
  };
  fs.writeFileSync(OUTPUT, JSON.stringify(output, null, 2) + "\n");
  console.log(`Wrote ${countries.length} countries to ${OUTPUT}`);
}

build().catch((err) => {
  console.error("Build failed:", err.message);
  process.exit(1);
});
// [AI-GENERATED] end of build-countries.js.
