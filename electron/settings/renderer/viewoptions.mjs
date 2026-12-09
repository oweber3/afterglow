// Every lyric view's own look options: a copy of "options" in web/shared/data/viewoptions.json
// (the one list; see its "about"). The settings window needs them before the backend is up and the
// main process checks what the page sends with them (model.mjs RULES), and the installed app does
// not ship web/, hence the copy. electron/test/settings-model.test.mjs fails when the two differ;
// to update this file, run from the repo root:
//   node electron/settings/renderer/viewoptions.mjs --write
export const VIEW_OPTION_SPECS = Object.freeze({
  "album_layout": {"kind":"choice","label":"Layout","help":"A big cover, or a song card at the top with the lyrics filling the screen","values":[["cover","Big cover"],["card","Card and lyrics"]],"default":"cover"},
  "album_card_style": {"kind":"choice","label":"Card style","help":"The song card's surface in the card layout","values":[["glass","Glass"],["tint","Album tint"],["clear","Clear"]],"default":"glass"},
  "album_cover_size": {"kind":"choice","label":"Cover size","help":"How big the cover is","values":[["small","Small"],["medium","Medium"],["large","Large"]],"default":"medium"},
  "album_corners": {"kind":"choice","label":"Cover corners","help":"The shape of the cover","values":[["square","Square"],["soft","Soft"],["round","Round"],["circle","Circle"]],"default":"soft"},
  "album_colors": {"kind":"choice","label":"Colors","help":"Follow the album, or one fixed color theme","values":[["album","Follow the album"],["mono","Mono"],["ember","Ember"],["ocean","Ocean"],["violet","Violet"],["forest","Forest"]],"default":"album"},
  "album_glow": {"kind":"choice","label":"Glow","help":"The colored light behind the cover","values":[["off","Off"],["soft","Soft"],["normal","Normal"],["strong","Strong"]],"default":"normal"},
  "album_align": {"kind":"choice","label":"Song details","help":"Title, artist and album under the cover, centered or on the left","values":[["center","Centered"],["left","Left"]],"default":"center"},
  "album_show_album": {"kind":"toggle","label":"Album name","help":"Show the album under the artist","default":false},
  "album_progress": {"kind":"toggle","label":"Progress bar","help":"Retired: the player bar has the time bar","default":true,"retired":true},
  "album_controls": {"kind":"toggle","label":"Player buttons","help":"Retired: the player bar has the buttons","default":true,"retired":true},
  "album_idle_text": {"kind":"toggle","label":"Nothing playing note","help":"Show a note while nothing is playing","default":true},
  "album_lyrics_size": {"kind":"choice","label":"Lyrics size","help":"Retired: the lyric size of each look sets it","values":[["small","Small"],["medium","Medium"],["large","Large"]],"default":"medium","retired":true},
  "album_lyrics_dim": {"kind":"choice","label":"Other lines","help":"How bright the lyric lines around the sung one are","values":[["faint","Faint"],["normal","Normal"],["bright","Bright"]],"default":"normal"},
  "bubbles_card_style": {"kind":"choice","label":"Song card","help":"How the song looks at the top of the chat","values":[["row","Side by side"],["stack","Contact"],["compact","Compact"]],"default":"row"},
  "bubbles_card_album": {"kind":"toggle","label":"Album name","help":"Show the album under the artist in the song card","default":false},
  "bubbles_theme": {"kind":"choice","label":"Bubble color","help":"The color of the sung side's bubbles","values":[["classic","Blue"],["album","Album color"],["gradient","Album gradient"],["green","Green"],["mono","Gray"]],"default":"classic"},
  "bubbles_shape": {"kind":"choice","label":"Bubble shape","help":"Retired: bubbles are always round","values":[["round","Round"],["pill","Pill"],["square","Square"]],"default":"round","retired":true},
  "bubbles_tail": {"kind":"choice","label":"Tails","help":"Retired: bubbles always have the corner tail","values":[["corner","Corner"],["curl","Curl"],["none","None"]],"default":"corner","retired":true},
  "bubbles_column": {"kind":"choice","label":"Chat width","help":"Retired: the chat is always the normal width","values":[["narrow","Narrow"],["normal","Normal"],["wide","Wide"]],"default":"normal","retired":true},
  "bubbles_history": {"kind":"choice","label":"Earlier lines","help":"Retired: the chat always keeps some earlier lines","values":[["few","Few"],["normal","Some"],["many","Many"]],"default":"normal","retired":true},
  "bubbles_bounce": {"kind":"choice","label":"Bounce","help":"How much the words and bubbles bounce as they're sung","values":[["calm","Calm"],["normal","Normal"],["lively","Lively"]],"default":"normal"},
  "bubbles_ripples": {"kind":"toggle","label":"Ripples","help":"Retired: ripples are always on","default":true,"retired":true},
  "bubbles_typing": {"kind":"toggle","label":"Typing dots","help":"Retired: typing dots are always on","default":true,"retired":true},
  "bubbles_duet_sides": {"kind":"toggle","label":"Singers on their own sides","help":"A duet gives each singer a side and their own bubble color","default":true},
  "bubbles_backing": {"kind":"toggle","label":"Backing vocals","help":"Backing vocals get a small bubble of their own","default":false},
  "bubbles_timestamp": {"kind":"toggle","label":"Time stamp","help":"The time over the first bubble, and again after a long silence","default":false},
  "bubbles_pause_sides": {"kind":"toggle","label":"Sides by pause","help":"Lines swap sides after a pause, never more than three in a row","default":false},
  "cascade_card": {"kind":"choice","label":"Song card","help":"The cover, title and artist of the song playing","values":[["off","Off"],["glass","Glass"],["minimal","Minimal"]],"default":"off"},
  "cascade_card_position": {"kind":"choice","label":"Card position","help":"Where the song card sits; bottom shares the player bar's strip on wide screens","values":[["top-left","Top left"],["top","Top"],["top-right","Top right"],["bottom-left","Bottom left"]],"default":"top-left"},
  "cascade_size": {"kind":"choice","label":"Current line size","help":"Retired: the lyric size of each look sets it","values":[["small","Small"],["medium","Medium"],["large","Large"]],"default":"medium","retired":true},
  "cascade_echo": {"kind":"choice","label":"Previous line","help":"How clearly the line just sung stays below the current one","values":[["off","Hidden"],["faint","Faint"],["clear","Clear"]],"default":"faint"},
  "cascade_spacing": {"kind":"choice","label":"Line spacing","help":"Retired: the rows are always the normal spacing","values":[["tight","Tight"],["normal","Normal"],["airy","Airy"]],"default":"normal","retired":true},
  "cascade_case": {"kind":"choice","label":"Letter case","help":"Show lyrics as written, in capitals or in small letters","values":[["as-is","As written"],["upper","CAPITALS"],["lower","small"]],"default":"as-is"},
  "cascade_theme": {"kind":"choice","label":"Colors","help":"Follow the album colors or use a fixed color theme","values":[["album","Album"],["warm","Warm"],["cool","Cool"],["mono","Mono"]],"default":"album"},
  "cascade_highlight": {"kind":"choice","label":"Word highlight","help":"How the word being sung stands out","values":[["glow","Glow"],["color","Color"],["none","None"]],"default":"glow"},
  "cascade_underline": {"kind":"choice","label":"Underline","help":"The line that sweeps under the words as they are sung","values":[["sweep","Glowing sweep"],["line","Simple line"],["off","Off"]],"default":"sweep"},
  "cascade_glow": {"kind":"choice","label":"Glow strength","help":"Brightness of the glow around words and behind the lyrics","values":[["off","Off"],["soft","Soft"],["normal","Normal"],["strong","Strong"]],"default":"normal"},
  "cascade_movement": {"kind":"choice","label":"Movement","help":"How much words bounce and lines tilt as they arrive and leave","values":[["calm","Calm"],["normal","Normal"],["lively","Lively"]],"default":"normal"},
  "constellation_card": {"kind":"choice","label":"Song card","help":"The star-chart plate with the cover, title and artist at the top","values":[["off","Off"],["plate","Plate"],["minimal","Minimal"]],"default":"off"},
  "constellation_card_position": {"kind":"choice","label":"Card position","help":"Where the song card sits along the top","values":[["left","Left"],["center","Center"],["right","Right"]],"default":"center"},
  "constellation_colors": {"kind":"choice","label":"Colors","help":"The glow of the newest star and the tint of links and words","values":[["album","Album"],["ice","Ice"],["gold","Gold"],["rose","Rose"],["mono","Mono"]],"default":"album"},
  "constellation_star_shape": {"kind":"choice","label":"Star shape","help":"How each word's star is drawn","values":[["four","4-point"],["six","6-point"],["dot","Dot"]],"default":"four"},
  "constellation_star_size": {"kind":"choice","label":"Star size","help":"The size of the stars","values":[["small","Small"],["medium","Medium"],["large","Large"]],"default":"medium"},
  "constellation_label_size": {"kind":"choice","label":"Word size","help":"Retired: the lyric size of each look sets it","values":[["small","Small"],["medium","Medium"],["large","Large"]],"default":"medium","retired":true},
  "constellation_links": {"kind":"choice","label":"Links","help":"The lines joining one word's star to the next","values":[["solid","Solid"],["dashed","Dashed"],["none","None"]],"default":"solid"},
  "constellation_link_brightness": {"kind":"choice","label":"Link brightness","help":"Retired: the links are always the normal brightness","values":[["faint","Faint"],["normal","Normal"],["bright","Bright"]],"default":"normal","retired":true},
  "constellation_sky": {"kind":"choice","label":"Sky stars","help":"How many small stars fill the sky behind the lyrics","values":[["none","None"],["sparse","Sparse"],["normal","Normal"],["dense","Dense"]],"default":"normal"},
  "constellation_drift": {"kind":"toggle","label":"Sky motion","help":"Retired: the sky always drifts and twinkles","default":true,"retired":true},
  "constellation_linger": {"kind":"choice","label":"Line stays","help":"How long a finished line stays before it fades","values":[["short","Short"],["normal","Normal"],["long","Long"]],"default":"normal"},
  "constellation_ghost": {"kind":"toggle","label":"Keep last line","help":"The previous line stays as a faint constellation behind the current one","default":false},
  "kinetic_card": {"kind":"choice","label":"Song card","help":"The song and artist at the top: always, or for the first few seconds of each song","values":[["always","Always"],["start","At start"],["off","Off"]],"default":"off"},
  "kinetic_card_place": {"kind":"choice","label":"Card position","help":"Where the song card sits along the top","values":[["left","Left"],["center","Center"]],"default":"left"},
  "kinetic_card_art": {"kind":"toggle","label":"Cover in card","help":"The album cover beside the song name","default":true},
  "kinetic_entrance": {"kind":"choice","label":"Entrance","help":"How each new word comes in","values":[["rise","Rise"],["zoom","Zoom"],["slide","Slide"]],"default":"rise"},
  "kinetic_speed": {"kind":"choice","label":"Speed","help":"How quickly words spring into place","values":[["calm","Calm"],["normal","Normal"],["snappy","Snappy"]],"default":"normal"},
  "kinetic_history": {"kind":"choice","label":"Earlier words","help":"How many of the line's earlier words stay above the current one","values":[["0","None"],["1","One"],["3","Three"]],"default":"3"},
  "kinetic_position": {"kind":"choice","label":"Word position","help":"Where the current word sits on screen","values":[["middle","Middle"],["lower","Lower"]],"default":"middle"},
  "kinetic_colour": {"kind":"choice","label":"Word color","help":"Accent: the song's color. Palette: each word takes the next album color","values":[["accent","Accent"],["palette","Palette"],["white","White"]],"default":"accent"},
  "kinetic_glow": {"kind":"choice","label":"Glow","help":"The light around the words","values":[["off","Off"],["soft","Soft"],["strong","Strong"]],"default":"soft"},
  "kinetic_blur": {"kind":"toggle","label":"Motion blur","help":"Soft blur while words move. Off uses less graphics power","default":true},
  "neon_card": {"kind":"choice","label":"Song card","help":"A small neon sign with the song and artist at the top: always, or for the first few seconds of each song","values":[["always","Always"],["start","At start"],["off","Off"]],"default":"always"},
  "neon_card_frame": {"kind":"choice","label":"Card frame","help":"Retired: the song card always has the tube frame","values":[["tube","Tube"],["pill","Pill"],["none","None"]],"default":"tube","retired":true},
  "neon_card_place": {"kind":"choice","label":"Card position","help":"Where the song card hangs along the top","values":[["center","Center"],["left","Left"]],"default":"center"},
  "neon_colours": {"kind":"choice","label":"Tube colors","help":"Album: the cover's colors. Classic: pink, cyan and amber. One color: the accent only","values":[["album","Album"],["classic","Classic"],["mono","One color"]],"default":"album"},
  "neon_glow": {"kind":"choice","label":"Glow","help":"How far the light spreads. Soft uses the least graphics power","values":[["soft","Soft"],["normal","Normal"],["intense","Intense"]],"default":"normal"},
  "neon_flicker": {"kind":"choice","label":"Flicker","help":"Off: words fade on. Subtle: a quick strike as each word lights. Lively: lit words buzz now and then too","values":[["off","Off"],["subtle","Subtle"],["lively","Lively"]],"default":"subtle"},
  "neon_outline": {"kind":"toggle","label":"Unlit tubes","help":"Show the glass outline of words not sung yet","default":true},
  "neon_wall": {"kind":"choice","label":"Wall","help":"The wall the sign hangs on","values":[["brick","Brick"],["plain","Plain"]],"default":"brick"},
  "neon_wash": {"kind":"toggle","label":"Light on the wall","help":"Retired: the lit tubes always light the wall","default":true,"retired":true},
  "ribbon_card": {"kind":"choice","label":"Song card","help":"The song and artist at the top on a small ribbon of their own: always, or for the first few seconds of each song","values":[["always","Always"],["start","At start"],["off","Off"]],"default":"always"},
  "ribbon_card_place": {"kind":"choice","label":"Card position","help":"Where the song card sits along the top","values":[["left","Left"],["center","Center"]],"default":"left"},
  "ribbon_card_progress": {"kind":"toggle","label":"Song progress","help":"The card's ribbon lights up as the song plays","default":true},
  "ribbon_wave": {"kind":"choice","label":"Wave","help":"How far the lines curve","values":[["flat","Flat"],["gentle","Gentle"],["deep","Deep"]],"default":"gentle"},
  "ribbon_trail": {"kind":"choice","label":"Trail","help":"Retired: the trail is always the normal width","values":[["off","Off"],["thin","Thin"],["normal","Normal"],["bold","Bold"]],"default":"normal","retired":true},
  "ribbon_head": {"kind":"choice","label":"Light at the tip","help":"The glow where the trail reaches the word being sung","values":[["off","Off"],["soft","Soft"],["bright","Bright"]],"default":"soft"},
  "ribbon_idle": {"kind":"toggle","label":"Ribbon between lines","help":"Retired: the ribbon always keeps moving between lines","default":true,"retired":true},
  "ribbon_speed": {"kind":"choice","label":"Speed","help":"How quickly lines slide in and out","values":[["calm","Calm"],["normal","Normal"],["snappy","Snappy"]],"default":"normal"},
  "ribbon_lift": {"kind":"toggle","label":"Lift the sung word","help":"The word being sung rises a little off the curve","default":true},
  "ribbon_sung": {"kind":"choice","label":"Sung words","help":"The color of words already sung","values":[["white","White"],["accent","Accent"],["dim","Dimmed"]],"default":"white"},
  "lens_song_card": {"kind":"toggle","label":"Song card","help":"The song and artist on top","default":true},
  "lens_highlight": {"kind":"color","label":"Sung words","help":"The color a word lights up in as it is sung, and keeps","values":[["accent","Accent"],["white","White"]],"default":"accent"},
  "aura_card": {"kind":"toggle","label":"Song card","help":"The song and artist at the top","default":true},
  "aura_intensity": {"kind":"choice","label":"Color strength","help":"How bright and saturated the colors are","values":[["soft","Soft"],["rich","Rich"],["vivid","Vivid"]],"default":"rich"},
  "aura_softness": {"kind":"choice","label":"Edges","help":"How blurred the colors' edges are","values":[["defined","Defined"],["soft","Soft"],["dreamy","Dreamy"]],"default":"soft"},
  "aura_drift": {"kind":"choice","label":"Drift","help":"How quickly the colors wander","values":[["slow","Slow"],["medium","Medium"],["fast","Fast"]],"default":"medium"},
  "aura_pulse": {"kind":"toggle","label":"Pulse","help":"The colors breathe with the music","default":true},
  "glass_song_card": {"kind":"toggle","label":"Song card","help":"The song and artist on top","default":true},
  "glass_surface": {"kind":"choice","label":"Card surface","help":"The card behind the words; Frosted blurs what is behind it so the words stay easy to read","values":[["glass","Glass"],["clear","Clear"],["frosted","Frosted"]],"default":"glass"},
  "glass_highlight": {"kind":"color","label":"Sung words","help":"The color of the words being sung","values":[["accent","Accent"],["white","White"]],"default":"accent"},
  "glass_rotation": {"kind":"choice","label":"Sway","help":"How far the card sways","values":[["off","Off"],["subtle","Subtle"],["gentle","Gentle"],["strong","Strong"]],"default":"gentle"},
  "glass_speed": {"kind":"choice","label":"Sway speed","help":"How quickly the card sways","values":[["slow","Slow"],["medium","Medium"],["fast","Fast"]],"default":"slow"},
  "glass_tilt": {"kind":"choice","label":"Tilt","help":"How far the card leans back","values":[["flat","Flat"],["slight","Slight"],["medium","Medium"],["steep","Steep"]],"default":"slight"},
  "lens_text": {"kind":"choice","label":"Text","help":"Glowing lit words, or plain text with no glow","values":[["glow","Glow"],["plain","Plain"]],"default":"glow"},
  "lens_accent_words": {"kind":"toggle","label":"Highlight random words","help":"A few words, picked at random, sit in a color box","default":true},
  "liquid_background": {"kind":"choice","label":"Background","help":"What sits behind the lyrics; Color pools shows bright pools of the album's colors drifting slowly","values":[["black","Black"],["art","Blurred album art"],["color","Album colors"],["pools","Color pools"],["cover","Album cover"]],"default":"black"},
  "liquid_highlight": {"kind":"color","label":"Goo","help":"The color a word oozes out of the last one in","values":[["accent","Accent"],["white","White"]],"default":"accent"},
  "liquid_melt": {"kind":"toggle","label":"Melt","help":"The line sags, drips and drains away at its end","default":true},
  "map_fills_display": {"kind":"toggle","label":"Fill display","help":"Use the whole display for the map","default":false},
  "map_tilted": {"kind":"toggle","label":"3D map","help":"Tilt the city as you follow the route","default":true},
  "map_background": {"kind":"choice","label":"Background","help":"What sits around the map when it doesn't fill the display; Color pools shows bright pools of the album's colors drifting slowly","values":[["black","Black"],["art","Blurred album art"],["color","Album colors"],["pools","Color pools"],["cover","Album cover"]],"default":"black"},
  "eclipse_flow": {"kind":"choice","label":"Flow across screens","help":"Let the eclipse cross between screens that sit side by side","values":[["auto","Automatic"],["on","On"],["off","Off"]],"default":"auto"},
  "notifications_background": {"kind":"choice","label":"Background","help":"What sits behind the lyrics; Color pools shows bright pools of the album's colors drifting slowly","values":[["black","Black"],["art","Blurred album art"],["color","Album colors"],["pools","Color pools"],["cover","Album cover"]],"default":"black"},
  "notifications_top": {"kind":"choice","label":"Top of screen","help":"Above the notifications: a lock-screen clock and date, or a card with the song, its cover and how far it has played","values":[["none","Nothing"],["clock","Clock"],["song","Now playing"]],"default":"none"},
});

// `node electron/settings/renderer/viewoptions.mjs --write`: copy the list again (Node only;
// the settings page and the main process never take this branch).
if (typeof process !== "undefined" && Array.isArray(process.argv) && process.argv.includes("--write")) {
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const fs = await import("node:fs");
  const self = fileURLToPath(import.meta.url);
  if (path.resolve(process.argv[1] || "") === self) {
    const list = path.resolve(path.dirname(self), "..", "..", "..", "web", "shared", "data", "viewoptions.json");
    const data = JSON.parse(fs.readFileSync(list, "utf8"));
    const text = fs.readFileSync(self, "utf8").replace(/\r\n/g, "\n"); // a Windows checkout has CRLF
    const start = text.indexOf("export const VIEW_OPTION_SPECS");
    const end = text.indexOf("});\n", start) + 4;
    const body = Object.entries(data.options).map(([k, s]) => `  ${JSON.stringify(k)}: ${JSON.stringify(s)},`).join("\n");
    fs.writeFileSync(self, `${text.slice(0, start)}export const VIEW_OPTION_SPECS = Object.freeze({\n${body}\n});\n${text.slice(end)}`);
    console.log(`viewoptions.mjs: ${Object.keys(data.options).length} options copied`);
  }
}
