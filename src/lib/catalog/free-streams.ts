import { itemKey, type Episode, type MediaDetail, type MediaItem, type SectionId, type Source } from "./types";

interface FreeEntry {
  id: string;
  section: SectionId;
  title: string;
  poster: string;
  backdrop?: string;
  year: number;
  rating: number;
  genres: string[];
  description: string;
  language: string;
  network: string;
  runtime: number;
  popularity: number;
  mediaType: "movie" | "tv";
  /** Official AniList ID when an entry also exists in the AniList catalog. */
  anilistId?: string;
  episodes: Omit<Episode, "id">[];
}

const iaImg = (iaId: string) => `https://archive.org/services/img/${iaId}`;
const ytImg = (ytId: string) => `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;

const FREE_ENTRIES: FreeEntry[] = [
  // ================= HOLLYWOOD (Public Domain Direct .mp4 Full Feature Films) =================
  {
    id: "night-of-the-living-dead",
    section: "hollywood",
    title: "Night of the Living Dead",
    poster: iaImg("Night.Of.The.Living.Dead_1080p"),
    backdrop: iaImg("Night.Of.The.Living.Dead_1080p"),
    year: 1968,
    rating: 7.8,
    genres: ["Horror", "Thriller", "Mystery"],
    description:
      "Strangers barricade themselves inside an isolated Pennsylvania farmhouse as the recently dead rise and lay siege through the night in George A. Romero's landmark horror classic.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 96,
    popularity: 99,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1968)",
        thumbnail: iaImg("Night.Of.The.Living.Dead_1080p"),
        runtime: 96,
        videoStreamUrl: "https://archive.org/download/Night.Of.The.Living.Dead_1080p/NightOfTheLivingDead.mp4",
      },
    ],
  },
  {
    id: "his-girl-friday",
    section: "hollywood",
    title: "His Girl Friday",
    poster: iaImg("his_girl_friday"),
    backdrop: iaImg("his_girl_friday"),
    year: 1940,
    rating: 7.9,
    genres: ["Comedy", "Drama", "Romance"],
    description:
      "Fast-talking newspaper editor Walter Burns tries every trick in the newsroom to keep his star reporter and ex-wife Hildy Johnson from remarrying and leaving journalism.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 92,
    popularity: 97,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1940)",
        thumbnail: iaImg("his_girl_friday"),
        runtime: 92,
        videoStreamUrl: "https://archive.org/download/his_girl_friday/his_girl_friday.mp4",
      },
    ],
  },
  {
    id: "the-general-1926",
    section: "hollywood",
    title: "The General",
    poster: iaImg("The_General_Buster_Keaton"),
    backdrop: iaImg("The_General_Buster_Keaton"),
    year: 1926,
    rating: 8.1,
    genres: ["Action", "Adventure", "Comedy"],
    description:
      "Buster Keaton stars as a locomotive engineer who launches a daring one-man rescue mission behind enemy lines after spies steal both his prized train and his fiancée.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 78,
    popularity: 96,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1926)",
        thumbnail: iaImg("The_General_Buster_Keaton"),
        runtime: 78,
        videoStreamUrl: "https://archive.org/download/The_General_Buster_Keaton/The_General.mp4",
      },
    ],
  },
  {
    id: "house-on-haunted-hill",
    section: "hollywood",
    title: "House on Haunted Hill",
    poster: iaImg("house_on_haunted_hill_ipod"),
    backdrop: iaImg("house_on_haunted_hill_ipod"),
    year: 1959,
    rating: 6.9,
    genres: ["Horror", "Mystery"],
    description:
      "Eccentric millionaire Frederick Loren invites five strangers to spend one night locked inside a rumored haunted mansion for a $10,000 prize—if they survive until morning.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 75,
    popularity: 95,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1959)",
        thumbnail: iaImg("house_on_haunted_hill_ipod"),
        runtime: 75,
        videoStreamUrl: "https://archive.org/download/house_on_haunted_hill_ipod/house_on_haunted_hill.mp4",
      },
    ],
  },
  {
    id: "carnival-of-souls",
    section: "hollywood",
    title: "Carnival of Souls",
    poster: iaImg("CarnivalofSouls"),
    backdrop: iaImg("CarnivalofSouls"),
    year: 1962,
    rating: 7.1,
    genres: ["Horror", "Mystery"],
    description:
      "After miraculously surviving a bridge car crash, a young church organist moves to Utah and finds herself haunted by eerie visions and drawn toward an abandoned lakeside pavilion.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 78,
    popularity: 94,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1962)",
        thumbnail: iaImg("CarnivalofSouls"),
        runtime: 78,
        videoStreamUrl: "https://archive.org/download/CarnivalofSouls/CarnivalOfSouls_512kb.mp4",
      },
    ],
  },
  {
    id: "the-stranger-1946",
    section: "hollywood",
    title: "The Stranger",
    poster: iaImg("the_stranger_1946"),
    backdrop: iaImg("the_stranger_1946"),
    year: 1946,
    rating: 7.4,
    genres: ["Drama", "Crime", "Mystery"],
    description:
      "An Allied war crimes investigator tracks a cunning fugitive hiding as a quiet New England college professor, closing in before anyone in town realizes the truth.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 95,
    popularity: 93,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1946)",
        thumbnail: iaImg("the_stranger_1946"),
        runtime: 95,
        videoStreamUrl: "https://archive.org/download/the_stranger_1946/the_stranger_1946_512kb.mp4",
      },
    ],
  },
  {
    id: "little-shop-of-horrors-1960",
    section: "hollywood",
    title: "The Little Shop of Horrors",
    poster: iaImg("TheLittleShopOfHorrors"),
    backdrop: iaImg("TheLittleShopOfHorrors"),
    year: 1960,
    rating: 6.4,
    genres: ["Comedy", "Horror"],
    description:
      "A clumsy Skid Row florist's assistant nurtures an unusual crossbred plant that brings fame to the shop—until he discovers its monstrous appetite.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 70,
    popularity: 92,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1960)",
        thumbnail: iaImg("TheLittleShopOfHorrors"),
        runtime: 70,
        videoStreamUrl: "https://archive.org/download/TheLittleShopOfHorrors/The%20Little%20Shop%20of%20Horrors.mp4",
      },
    ],
  },
  {
    id: "jungle-book-1942",
    section: "hollywood",
    title: "Jungle Book",
    poster: iaImg("JungleBook"),
    backdrop: iaImg("JungleBook"),
    year: 1942,
    rating: 6.9,
    genres: ["Action", "Adventure", "Drama"],
    description:
      "Raised among wolves in the Indian jungle, young Mowgli returns to a nearby village where human greed for lost treasure collides with the law of the wild.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 108,
    popularity: 91,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1942)",
        thumbnail: iaImg("JungleBook"),
        runtime: 108,
        videoStreamUrl: "https://archive.org/download/JungleBook/Jungle_Book.mp4",
      },
    ],
  },
  {
    id: "suddenly-1954",
    section: "hollywood",
    title: "Suddenly",
    poster: iaImg("suddenly"),
    backdrop: iaImg("suddenly"),
    year: 1954,
    rating: 6.8,
    genres: ["Action", "Crime", "Drama"],
    description:
      "Frank Sinatra stars as a cold-blooded hitman who hijacks a family's home overlooking the railroad station in the sleepy California town of Suddenly.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 75,
    popularity: 90,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1954)",
        thumbnail: iaImg("suddenly"),
        runtime: 75,
        videoStreamUrl: "https://archive.org/download/suddenly/suddenly.mp4",
      },
    ],
  },
  {
    id: "dressed-to-kill-1946",
    section: "hollywood",
    title: "Dressed to Kill",
    poster: iaImg("dressed_to_kill"),
    backdrop: iaImg("dressed_to_kill"),
    year: 1946,
    rating: 7.0,
    genres: ["Drama", "Crime", "Mystery"],
    description:
      "Sherlock Holmes and Dr. Watson race across London against a ruthless criminal syndicate to recover three musical boxes concealing the hidden Bank of England engraving plates.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 72,
    popularity: 89,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1946)",
        thumbnail: iaImg("dressed_to_kill"),
        runtime: 72,
        videoStreamUrl: "https://archive.org/download/dressed_to_kill/dressed_to_kill.mp4",
      },
    ],
  },
  {
    id: "fast-and-furious-1954",
    section: "hollywood",
    title: "The Fast and the Furious",
    poster: iaImg("TheFastandtheFuriousJohnIreland1954goofyrip"),
    backdrop: iaImg("TheFastandtheFuriousJohnIreland1954goofyrip"),
    year: 1954,
    rating: 5.5,
    genres: ["Action", "Crime", "Drama"],
    description:
      "Framed for murder, a fugitive escapes jail and hijacks a sports car—entering a cross-border endurance race to outrun police toward the Mexican border.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 73,
    popularity: 88,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1954)",
        thumbnail: iaImg("TheFastandtheFuriousJohnIreland1954goofyrip"),
        runtime: 73,
        videoStreamUrl:
          "https://archive.org/download/TheFastandtheFuriousJohnIreland1954goofyrip/TheFastandtheFuriousJohnIreland1954goofyrip.mp4",
      },
    ],
  },
  {
    id: "voyage-planet-prehistoric-women",
    section: "hollywood",
    title: "Voyage to the Planet of Prehistoric Women",
    poster: iaImg("VoyagetothePlanetofPrehistoricWomen"),
    backdrop: iaImg("VoyagetothePlanetofPrehistoricWomen"),
    year: 1967,
    rating: 4.8,
    genres: ["Sci-Fi", "Adventure", "Comedy"],
    description:
      "Astronauts touch down on Venus, encountering giant prehistoric reptiles, strange alien seas, and telepathic inhabitants defending their world.",
    language: "English",
    network: "Public Domain Cinema",
    runtime: 78,
    popularity: 86,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Movie (1967)",
        thumbnail: iaImg("VoyagetothePlanetofPrehistoricWomen"),
        runtime: 78,
        videoStreamUrl:
          "https://archive.org/download/VoyagetothePlanetofPrehistoricWomen/VoyagetothePlanetofPrehistoricWomen.mp4",
      },
    ],
  },

  // ================= CARTOONS (Public Domain & CC Full Movies & Animated Series) =================
  {
    id: "superman-1941-series",
    section: "cartoons",
    title: "Superman (Classic Animated Series)",
    poster: iaImg("superman_1941"),
    backdrop: iaImg("superman_1941"),
    year: 1941,
    rating: 8.0,
    genres: ["Animation", "Action", "Sci-Fi"],
    description:
      "Max Fleischer's landmark Technicolor animated series following Clark Kent and Lois Lane as Superman battles mad scientists, giant robots, and natural disasters.",
    language: "English",
    network: "Fleischer Studios",
    runtime: 10,
    popularity: 99,
    mediaType: "tv",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "The Mad Scientist",
        thumbnail: iaImg("superman_1941"),
        runtime: 10,
        videoStreamUrl: "https://archive.org/download/superman_1941/superman_1941_512kb.mp4",
      },
      {
        number: 2,
        season: 1,
        title: "The Mechanical Monsters",
        thumbnail: iaImg("superman_the_mechanical_monsters"),
        runtime: 10,
        videoStreamUrl:
          "https://archive.org/download/superman_the_mechanical_monsters/superman_the_mechanical_monsters_512kb.mp4",
      },
      {
        number: 3,
        season: 1,
        title: "Billion Dollar Limited",
        thumbnail: iaImg("superman_billion_dollar_limited"),
        runtime: 9,
        videoStreamUrl: "https://archive.org/download/superman_billion_dollar_limited/billion_dollar_limited.mp4",
      },
      {
        number: 4,
        season: 1,
        title: "Electric Earthquake",
        thumbnail: iaImg("superman_electric_earthquake"),
        runtime: 9,
        videoStreamUrl:
          "https://archive.org/download/superman_electric_earthquake/superman_electric_earthquake_512kb.mp4",
      },
      {
        number: 5,
        season: 1,
        title: "Volcano",
        thumbnail: iaImg("superman_volcano"),
        runtime: 9,
        videoStreamUrl: "https://archive.org/download/superman_volcano/Superman-08-Volcano.mp4",
      },
    ],
  },
  {
    id: "gullivers-travels-1939",
    section: "cartoons",
    title: "Gulliver's Travels",
    poster: iaImg("GulliversTravels"),
    backdrop: iaImg("GulliversTravels"),
    year: 1939,
    rating: 6.8,
    genres: ["Animation", "Adventure", "Comedy"],
    description:
      "Shipwrecked sailor Lemuel Gulliver washes ashore in the tiny kingdom of Lilliput, where he must unite two feuding royal courts before war breaks out.",
    language: "English",
    network: "Fleischer Studios",
    runtime: 76,
    popularity: 96,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Animated Feature (1939)",
        thumbnail: iaImg("GulliversTravels"),
        runtime: 76,
        videoStreamUrl: "https://archive.org/download/GulliversTravels/gullivers_travels1939.mp4",
      },
    ],
  },
  {
    id: "popeye-the-sailor",
    section: "cartoons",
    title: "Popeye the Sailor",
    poster: iaImg("Popeye_forPresident"),
    backdrop: iaImg("Popeye_forPresident"),
    year: 1954,
    rating: 7.4,
    genres: ["Animation", "Comedy", "Action"],
    description:
      "Spinach-powered mariner Popeye squares off against rival Bluto in classic animated misadventures packed with slapstick rivalry and nautical chases.",
    language: "English",
    network: "Famous Studios",
    runtime: 7,
    popularity: 95,
    mediaType: "tv",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Popeye for President",
        thumbnail: iaImg("Popeye_forPresident"),
        runtime: 7,
        videoStreamUrl: "https://archive.org/download/Popeye_forPresident/Popeye_forPresident_512kb.mp4",
      },
      {
        number: 2,
        season: 1,
        title: "Private Eye Popeye",
        thumbnail: iaImg("popeye_private_eye_popeye"),
        runtime: 7,
        videoStreamUrl: "https://archive.org/download/popeye_private_eye_popeye/popeye_private_eye_popeye_512kb.mp4",
      },
    ],
  },
  {
    id: "sintel-2010",
    section: "cartoons",
    title: "Sintel",
    poster: iaImg("Sintel"),
    backdrop: iaImg("Sintel"),
    year: 2010,
    rating: 7.6,
    genres: ["Animation", "Action", "Drama"],
    description:
      "A lone wanderer crosses harsh wastelands and ancient cities searching for a baby dragon she befriended—until a heartbreaking truth awaits at journey's end.",
    language: "English",
    network: "Blender Open Movie",
    runtime: 15,
    popularity: 94,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Film (HD)",
        thumbnail: iaImg("Sintel"),
        runtime: 15,
        videoStreamUrl: "https://archive.org/download/Sintel/sintel-2048-stereo.mp4",
      },
    ],
  },
  {
    id: "sita-sings-the-blues",
    section: "cartoons",
    title: "Sita Sings the Blues",
    poster: iaImg("Sita_Sings_the_Blues"),
    backdrop: iaImg("Sita_Sings_the_Blues"),
    year: 2008,
    rating: 7.5,
    genres: ["Animation", "Drama", "Comedy"],
    description:
      "Nina Paley's acclaimed animated musical weaves ancient tales from the Ramayana together with jazz vocals and shadow-puppetry commentary.",
    language: "English",
    network: "Open Cinema (CC0)",
    runtime: 82,
    popularity: 93,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Animated Feature (2008)",
        thumbnail: iaImg("Sita_Sings_the_Blues"),
        runtime: 82,
        videoStreamUrl: "https://archive.org/download/Sita_Sings_the_Blues/SITA_SINGS_MOVIE_ONLY.mp4",
      },
    ],
  },
  {
    id: "big-buck-bunny",
    section: "cartoons",
    title: "Big Buck Bunny",
    poster: iaImg("BigBuckBunny_124"),
    backdrop: iaImg("BigBuckBunny_124"),
    year: 2008,
    rating: 7.2,
    genres: ["Animation", "Comedy", "Action"],
    description:
      "A gentle giant rabbit's peaceful meadow morning goes sideways when three mischievous forest rodents cross the line—sparking an inventive woodland payback.",
    language: "English",
    network: "Blender Open Movie",
    runtime: 10,
    popularity: 92,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Film (720p HD)",
        thumbnail: iaImg("BigBuckBunny_124"),
        runtime: 10,
        videoStreamUrl: "https://archive.org/download/BigBuckBunny_124/Content/big_buck_bunny_720p_surround.mp4",
      },
    ],
  },
  {
    id: "elephants-dream",
    section: "cartoons",
    title: "Elephants Dream",
    poster: iaImg("ElephantsDream"),
    backdrop: iaImg("ElephantsDream"),
    year: 2006,
    rating: 6.5,
    genres: ["Animation", "Sci-Fi", "Drama"],
    description:
      "Two companions navigate a surreal, shifting mechanical world of towering wires and gears as perception and reality fracture around them.",
    language: "English",
    network: "Blender Open Movie",
    runtime: 11,
    popularity: 90,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Film (HD)",
        thumbnail: iaImg("ElephantsDream"),
        runtime: 11,
        videoStreamUrl: "https://archive.org/download/ElephantsDream/ed_1024.mp4",
      },
    ],
  },
  {
    id: "betty-boop-classics",
    section: "cartoons",
    title: "Betty Boop Classics",
    poster: iaImg("bb_snow_white"),
    backdrop: iaImg("bb_snow_white"),
    year: 1933,
    rating: 7.5,
    genres: ["Animation", "Comedy", "Horror"],
    description:
      "Jazz-age animation icons featuring Betty Boop, Koko the Clown, and Bimbo alongside Cab Calloway's timeless surreal musical numbers.",
    language: "English",
    network: "Fleischer Studios",
    runtime: 7,
    popularity: 89,
    mediaType: "tv",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Snow-White (1933)",
        thumbnail: iaImg("bb_snow_white"),
        runtime: 7,
        videoStreamUrl: "https://archive.org/download/bb_snow_white/bb_snow_white_512kb.mp4",
      },
      {
        number: 2,
        season: 1,
        title: "Minnie the Moocher (1932)",
        thumbnail: iaImg("bb_minnie_the_moocher"),
        runtime: 8,
        videoStreamUrl: "https://archive.org/download/bb_minnie_the_moocher/bb_minnie_the_moocher_512kb.mp4",
      },
    ],
  },
  {
    id: "woody-woodpecker-pantry-panic",
    section: "cartoons",
    title: "Woody Woodpecker: Pantry Panic",
    poster: iaImg("woody_woodpecker_pantry_panic"),
    backdrop: iaImg("woody_woodpecker_pantry_panic"),
    year: 1941,
    rating: 7.1,
    genres: ["Animation", "Comedy"],
    description:
      "Instead of migrating south for winter, Woody Woodpecker stays behind—only to run out of food and face off with a hungry alley cat during a snowstorm.",
    language: "English",
    network: "Walter Lantz",
    runtime: 7,
    popularity: 88,
    mediaType: "movie",
    episodes: [
      {
        number: 1,
        season: 1,
        title: "Full Episode (1941)",
        thumbnail: iaImg("woody_woodpecker_pantry_panic"),
        runtime: 7,
        videoStreamUrl:
          "https://archive.org/download/woody_woodpecker_pantry_panic/woody_woodpecker_pantry_panic_512kb.mp4",
      },
    ],
  },

  // ================= BOLLYWOOD (Catalog Ready for Custom/API Stream Resolver) =================
  {
    id: "super-30",
    section: "bollywood",
    title: "Super 30",
    poster: ytImg("8ILtaoNXdh4"),
    backdrop: ytImg("8ILtaoNXdh4"),
    year: 2019,
    rating: 7.9,
    genres: ["Drama", "Biography"],
    description:
      "Mathematician Anand Kumar leaves behind a lucrative coaching career to mentor thirty underprivileged students for India's toughest engineering entrance exam.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 154,
    popularity: 99,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (4K)", thumbnail: ytImg("8ILtaoNXdh4"), runtime: 154, videoStreamUrl: null }],
  },
  {
    id: "singham-returns",
    section: "bollywood",
    title: "Singham Returns",
    poster: ytImg("waerCCAJeUc"),
    backdrop: ytImg("waerCCAJeUc"),
    year: 2014,
    rating: 6.4,
    genres: ["Action", "Crime", "Drama"],
    description:
      "Fearless Deputy Commissioner Bajirao Singham uncovers a massive conspiracy involving black money and corrupt politicians in Mumbai.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 142,
    popularity: 98,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (4K)", thumbnail: ytImg("waerCCAJeUc"), runtime: 142, videoStreamUrl: null }],
  },
  {
    id: "raanjhanaa",
    section: "bollywood",
    title: "Raanjhanaa",
    poster: ytImg("M9rgXcKMzVs"),
    backdrop: ytImg("M9rgXcKMzVs"),
    year: 2013,
    rating: 7.6,
    genres: ["Drama", "Romance"],
    description:
      "Kundan falls hopelessly in love with Zoya on the ghats of Varanasi, sparking a decade-spanning journey from childhood devotion to Delhi politics.",
    language: "Hindi",
    network: "Ultra Bollywood",
    runtime: 140,
    popularity: 97,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (4K)", thumbnail: ytImg("M9rgXcKMzVs"), runtime: 140, videoStreamUrl: null }],
  },
  {
    id: "ek-hi-raasta",
    section: "bollywood",
    title: "Ek Hi Raasta",
    poster: ytImg("N8RX9oeSCCo"),
    backdrop: ytImg("N8RX9oeSCCo"),
    year: 1993,
    rating: 6.2,
    genres: ["Action", "Drama", "Thriller"],
    description:
      "An army officer discovers a treacherous plot behind his brother's death and takes on a dangerous criminal mastermind to protect the nation.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 150,
    popularity: 95,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (HD)", thumbnail: ytImg("N8RX9oeSCCo"), runtime: 150, videoStreamUrl: null }],
  },
  {
    id: "oozham",
    section: "bollywood",
    title: "Oozham",
    poster: ytImg("AmGPNopQjHo"),
    backdrop: ytImg("AmGPNopQjHo"),
    year: 2016,
    rating: 6.8,
    genres: ["Action", "Crime", "Thriller"],
    description:
      "An explosives specialist returns home from overseas after tragedy strikes his family, devising a meticulous plan of retaliation.",
    language: "Hindi",
    network: "Rajshri",
    runtime: 138,
    popularity: 94,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("AmGPNopQjHo"), runtime: 138, videoStreamUrl: null }],
  },
  {
    id: "dashing-gambler",
    section: "bollywood",
    title: "Dashing Gambler",
    poster: ytImg("sLiANTnOpro"),
    backdrop: ytImg("sLiANTnOpro"),
    year: 2015,
    rating: 6.5,
    genres: ["Action", "Comedy", "Thriller"],
    description:
      "A street-smart hustler becomes entangled in a high-stakes heist and must outwit gangsters and crooked officials alike.",
    language: "Hindi",
    network: "Rajshri",
    runtime: 135,
    popularity: 92,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("sLiANTnOpro"), runtime: 135, videoStreamUrl: null }],
  },
  {
    id: "bhagyawan",
    section: "bollywood",
    title: "Bhagyawan",
    poster: ytImg("qANHXJmSJlE"),
    backdrop: ytImg("qANHXJmSJlE"),
    year: 1993,
    rating: 6.1,
    genres: ["Drama", "Action", "Comedy"],
    description:
      "A devoted brother sacrifices everything for his family until betrayal and greed test every bond he fought to build.",
    language: "Hindi",
    network: "Ultra Bollywood",
    runtime: 155,
    popularity: 90,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("qANHXJmSJlE"), runtime: 155, videoStreamUrl: null }],
  },
  {
    id: "waqt-ki-awaz",
    section: "bollywood",
    title: "Waqt Ki Awaz",
    poster: ytImg("ww4-sTlaAiM"),
    backdrop: ytImg("ww4-sTlaAiM"),
    year: 1988,
    rating: 6.3,
    genres: ["Action", "Drama"],
    description:
      "A hardworking truck driver stands up against a corrupt industrialist after marrying into a wealthy family in this 80s action drama.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 158,
    popularity: 89,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (HD)", thumbnail: ytImg("ww4-sTlaAiM"), runtime: 158, videoStreamUrl: null }],
  },
  {
    id: "tejaa-hd",
    section: "bollywood",
    title: "Tejaa",
    poster: ytImg("yMxwTdySeSo"),
    backdrop: ytImg("yMxwTdySeSo"),
    year: 1990,
    rating: 6.0,
    genres: ["Action", "Crime"],
    description:
      "After witnessing his parents' murder as a boy, Tejaa grows up determined to bring down the gang leaders responsible.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 145,
    popularity: 88,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (HD)", thumbnail: ytImg("yMxwTdySeSo"), runtime: 145, videoStreamUrl: null }],
  },
  {
    id: "aulad-1987",
    section: "bollywood",
    title: "Aulad",
    poster: ytImg("60hPVislCVo"),
    backdrop: ytImg("60hPVislCVo"),
    year: 1987,
    rating: 6.4,
    genres: ["Drama", "Family"],
    description:
      "A heartwarming family saga exploring parenthood, sacrifice, and enduring bonds across generations.",
    language: "Hindi",
    network: "Shemaroo Movies",
    runtime: 152,
    popularity: 87,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("60hPVislCVo"), runtime: 152, videoStreamUrl: null }],
  },
  {
    id: "the-killers-1969",
    section: "bollywood",
    title: "The Killers (Hum Sab Qatil Hai)",
    poster: ytImg("nV09hG9RabE"),
    backdrop: ytImg("nV09hG9RabE"),
    year: 1969,
    rating: 6.2,
    genres: ["Action", "Adventure", "Comedy"],
    description:
      "Dara Singh leads a classic retro action caper packed with undercover spies, stunts, and musical intrigue.",
    language: "Hindi",
    network: "Rajshri",
    runtime: 132,
    popularity: 86,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("nV09hG9RabE"), runtime: 132, videoStreamUrl: null }],
  },

  // ================= TOLLYWOOD (Catalog Ready for Custom/API Stream Resolver) =================
  {
    id: "mirchi-telugu",
    section: "tollywood",
    title: "Mirchi",
    poster: ytImg("b8dvhBPrGtw"),
    backdrop: ytImg("b8dvhBPrGtw"),
    year: 2013,
    rating: 7.4,
    genres: ["Action", "Drama", "Romance"],
    description:
      "Jai returns from Italy to rural Andhra Pradesh, entering a rival faction's household with the quiet goal of ending a generations-long feud.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 155,
    popularity: 99,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("b8dvhBPrGtw"), runtime: 155, videoStreamUrl: null }],
  },
  {
    id: "naayak-telugu",
    section: "tollywood",
    title: "Naayak",
    poster: ytImg("W03c_X8VcV0"),
    backdrop: ytImg("W03c_X8VcV0"),
    year: 2013,
    rating: 6.4,
    genres: ["Action", "Comedy", "Drama"],
    description:
      "A software engineer in Hyderabad becomes tangled in a mystery when his lookalike begins taking out corrupt figures across the city.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 158,
    popularity: 98,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("W03c_X8VcV0"), runtime: 158, videoStreamUrl: null }],
  },
  {
    id: "gabbar-singh-telugu",
    section: "tollywood",
    title: "Gabbar Singh",
    poster: ytImg("EztUsjJAh0E"),
    backdrop: ytImg("EztUsjJAh0E"),
    year: 2012,
    rating: 7.1,
    genres: ["Action", "Comedy"],
    description:
      "Unconventional police officer Venkataratnam Naidu takes charge of Kondaveedu, clashing head-on with local strongman Siddhappa.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 152,
    popularity: 97,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("EztUsjJAh0E"), runtime: 152, videoStreamUrl: null }],
  },
  {
    id: "govindudu-andarivadele",
    section: "tollywood",
    title: "Govindudu Andarivadele",
    poster: ytImg("nVsJLEIMnmE"),
    backdrop: ytImg("nVsJLEIMnmE"),
    year: 2014,
    rating: 6.4,
    genres: ["Drama", "Action", "Family"],
    description:
      "An NRI student visits his ancestral Indian village hoping to heal an old rift between his estranged father and grandfather.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 145,
    popularity: 96,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("nVsJLEIMnmE"), runtime: 145, videoStreamUrl: null }],
  },
  {
    id: "sakhi-telugu",
    section: "tollywood",
    title: "Sakhi",
    poster: ytImg("pM489IjTJ8c"),
    backdrop: ytImg("pM489IjTJ8c"),
    year: 2000,
    rating: 8.3,
    genres: ["Drama", "Romance", "Comedy"],
    description:
      "Karthik and Shakti elope in secret after their families oppose their marriage, discovering how fragile young love is when real life sets in.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 156,
    popularity: 95,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("pM489IjTJ8c"), runtime: 156, videoStreamUrl: null }],
  },
  {
    id: "rudrangi-telugu",
    section: "tollywood",
    title: "Rudrangi",
    poster: ytImg("daWU9FpqDLo"),
    backdrop: ytImg("daWU9FpqDLo"),
    year: 2023,
    rating: 7.0,
    genres: ["Action", "Thriller", "Drama"],
    description:
      "Set in feudal Telangana, an uprising brews against a ruthless local ruler when villagers rally to reclaim their dignity.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 140,
    popularity: 93,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("daWU9FpqDLo"), runtime: 140, videoStreamUrl: null }],
  },
  {
    id: "dalam-telugu",
    section: "tollywood",
    title: "Dalam",
    poster: ytImg("B1y1wQOMfys"),
    backdrop: ytImg("B1y1wQOMfys"),
    year: 2013,
    rating: 7.1,
    genres: ["Action", "Crime", "Drama"],
    description:
      "Former rebels who surrender in hopes of a peaceful civilian life find themselves coerced back into danger by ruthless handlers.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 138,
    popularity: 92,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("B1y1wQOMfys"), runtime: 138, videoStreamUrl: null }],
  },
  {
    id: "laggam-telugu",
    section: "tollywood",
    title: "Laggam",
    poster: ytImg("SI55KI4Sr3I"),
    backdrop: ytImg("SI55KI4Sr3I"),
    year: 2024,
    rating: 6.8,
    genres: ["Drama", "Comedy", "Family"],
    description:
      "A lively Telangana wedding turns into a hilarious clash of traditions, pride, and unexpected confessions between two families.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 135,
    popularity: 91,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("SI55KI4Sr3I"), runtime: 135, videoStreamUrl: null }],
  },
  {
    id: "savitri-telugu",
    section: "tollywood",
    title: "Savitri",
    poster: ytImg("JYApzdYCQew"),
    backdrop: ytImg("JYApzdYCQew"),
    year: 2016,
    rating: 6.1,
    genres: ["Drama", "Comedy", "Romance"],
    description:
      "From childhood obsession with marriage to a chance train encounter, Savitri's whirlwind romance faces comedic family chaos.",
    language: "Telugu",
    network: "Volga Video",
    runtime: 132,
    popularity: 90,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("JYApzdYCQew"), runtime: 132, videoStreamUrl: null }],
  },
  {
    id: "paisa-telugu",
    section: "tollywood",
    title: "Paisa",
    poster: ytImg("rdiNEgtOnGo"),
    backdrop: ytImg("rdiNEgtOnGo"),
    year: 2014,
    rating: 6.0,
    genres: ["Action", "Drama"],
    description:
      "A brazen young model discovers a bag packed with crores of illicit cash, kicking off a high-speed chase through Hyderabad.",
    language: "Telugu",
    network: "Volga Video",
    runtime: 130,
    popularity: 89,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie (HD)", thumbnail: ytImg("rdiNEgtOnGo"), runtime: 130, videoStreamUrl: null }],
  },
  {
    id: "mayookha-telugu",
    section: "tollywood",
    title: "Mayookha",
    poster: ytImg("02RUyYdmyVc"),
    backdrop: ytImg("02RUyYdmyVc"),
    year: 2024,
    rating: 6.5,
    genres: ["Horror", "Thriller", "Mystery"],
    description:
      "Unsettling supernatural occurrences surround a remote estate as buried family secrets come back to haunt the living.",
    language: "Telugu",
    network: "Sri Balaji Movies",
    runtime: 128,
    popularity: 88,
    mediaType: "movie",
    episodes: [{ number: 1, season: 1, title: "Full Movie", thumbnail: ytImg("02RUyYdmyVc"), runtime: 128, videoStreamUrl: null }],
  },

];

const BY_ID = new Map(FREE_ENTRIES.map((e) => [e.id, e]));
const BY_ANILIST = new Map(FREE_ENTRIES.filter((e) => e.anilistId).map((e) => [e.anilistId!, e]));

function toMediaItem(e: FreeEntry): MediaItem {
  return {
    key: itemKey("archive", e.id),
    id: e.id,
    source: "archive",
    section: e.section,
    title: e.title,
    poster: e.poster,
    posterHd: e.poster,
    backdrop: e.backdrop ?? e.poster,
    year: e.year,
    rating: e.rating,
    genres: e.genres,
    description: e.description,
    language: e.language,
    network: e.network,
    status: "Available",
    runtime: e.runtime,
    episodesCount: e.episodes.length,
    popularity: e.popularity,
    mediaType: e.mediaType,
    videoStreamUrl: e.episodes[0]?.videoStreamUrl ?? null,
  };
}

export function getFreeSectionItems(section: SectionId): MediaItem[] {
  return FREE_ENTRIES.filter((e) => e.section === section).map(toMediaItem);
}

export function getFreeDetail(id: string): MediaDetail | null {
  const e = BY_ID.get(id);
  if (!e) return null;
  return {
    ...toMediaItem(e),
    episodes: e.episodes.map((ep) => ({
      ...ep,
      id: `${e.id}-${ep.number}`,
    })),
    cast: [],
  };
}

/** Resolves an official full-episode/movie stream URL for a given source, id, and episode number. */
export function getOfficialEpisodeStream(source: Source, id: string, episode = 1): string | null {
  if (source === "archive") {
    const entry = BY_ID.get(id);
    if (!entry) return null;
    const ep = entry.episodes.find((item) => item.number === episode) ?? (episode === 1 ? entry.episodes[0] : undefined);
    return ep?.videoStreamUrl ?? null;
  }
  if (source === "anilist") {
    const entry = BY_ANILIST.get(id);
    if (!entry) return null;
    const ep = entry.episodes.find((item) => item.number === episode);
    return ep?.videoStreamUrl ?? null;
  }
  return null;
}

/** Annotates matching AniList items with Episode 1 official stream URL when available. */
export function annotateOfficialStreams(items: MediaItem[]): MediaItem[] {
  return items.map((item) => {
    if (item.source !== "anilist" || item.videoStreamUrl) return item;
    const entry = BY_ANILIST.get(item.id);
    const stream = entry?.episodes[0]?.videoStreamUrl;
    return stream ? { ...item, videoStreamUrl: stream } : item;
  });
}

export function searchFreeStreams(query: string): MediaItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return FREE_ENTRIES.filter(
    (e) =>
      e.title.toLowerCase().includes(q) ||
      e.genres.some((g) => g.toLowerCase().includes(q)) ||
      e.description.toLowerCase().includes(q),
  ).map(toMediaItem);
}
