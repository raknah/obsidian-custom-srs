/**
 * Where to begin when you know no poem: names of pages on Wikisource and one line on what each is about. No verse
 * is here: the text is fetched when you pick one. Every page was fetched and gave its poem on 2026-12-26.
 */
export interface PoemIdea { lang: string; page: string; by: string; about: string }
export const ideaTitle = (page: string): string => page.split('/').pop()!.replace(/\s*\([^()]*\)$/u, '');
const of = (lang: string, by: string, ...xs: [string, string][]): PoemIdea[] => xs.map(([page, about]) => ({ lang, page, by, about }));

export const POEM_IDEAS: readonly PoemIdea[] = [
  ...of('de', 'Johann Wolfgang von Goethe',
    ['Ein Gleiches', 'Evening: everything goes quiet, and soon you will too'],
    ['Wandrers Nachtlied', 'Someone tired of the struggle asks for peace'],
    ['Nähe des Geliebten (1827)', 'A person far away is near in everything'],
    ['Gesang der Geister über den Wassern', 'The soul is like water, fate is like wind']),
  ...of('de', 'Rainer Maria Rilke',
    ['Herbst (Rilke)', 'All of us are falling, and something holds the fall'],
    ['Herbsttag', 'The last warm days, and who is alone in them'],
    ['Der Panther', 'A panther behind bars, and what he no longer sees']),
  ...of('de', 'Joseph von Eichendorff',
    ['Mondnacht', 'The sky kisses the earth, and the soul flies home'],
    ['Wünschelrute', 'Four lines: a song sleeps in all things']),
  ...of('de', 'Eduard Mörike',
    ['Septembermorgen', 'Mist, just before a golden day'],
    ['Er ist’s', 'Spring is heard before it is seen']),
  ...of('de', 'Friedrich Hölderlin', ['Hälfte des Lebens', 'Summer on a lake, then the fear of winter']),
  ...of('de', 'Conrad Ferdinand Meyer', ['Der römische Brunnen', 'A fountain that takes and gives, and is at rest']),
  ...of('de', 'Matthias Claudius', ['Abendlied (Matthias Claudius)', 'The moon has risen. It ends with a wish for the sick neighbour']),
  ...of('de', 'Theodor Storm', ['Die Stadt (Storm)', 'A grey town by the sea, loved all the same']),
  ...of('el', 'Κωνσταντίνος Καβάφης',
    ['Φωνές', 'The voices of those we have lost, heard in dreams'],
    ['Οσο μπορείς', 'If you cannot live as you wish, at least do not cheapen it'],
    ['Κεριά', 'The days to come are lit candles, the past ones are spent'],
    ['Ιθάκη', 'Wish for a long road'],
    ['Θερμοπύλες', 'Honour to those who keep their post, knowing how it ends'],
    ['Απολείπειν ο θεός Αντώνιον', 'How to say goodbye with courage'],
    ['Ένας γέρος', 'An old man in a café thinks of all he put off'],
    ['Η πόλις', 'You will find no other place: the city comes with you'],
    ['Μακρυά', 'A memory almost gone']),
  ...of('el', 'Δημήτρης Λιπέρτης',
    ['Βούττημα ήλιου', 'In Cypriot: a dying man asks a girl for a candle at his grave'],
    ['Η φτώχεια (Λιπέρτης)', 'In Cypriot: poverty, and the dignity of the poor']),
  ...of('el', 'Βασίλης Μιχαηλίδης', ['Η ανεράδα', 'In Cypriot: a young man under a fairy’s spell']),
  ...of('fr', 'Paul Verlaine',
    ['Poèmes saturniens (1866)/Chanson d’automne', 'Autumn as a violin, and being carried off like a leaf'],
    ['Romances sans paroles (1891)/Il pleure dans mon cœur', 'Rain on the town, and a sadness without a reason'],
    ['Sagesse (1893)/Le ciel est par-dessus le toit', 'A quiet sky from a window: what have you done with your youth?']),
  ...of('fr', 'Charles Baudelaire', ['Le Parnasse contemporain/1866/Recueillement', 'He speaks to his pain as to a child, while evening falls']),
];
