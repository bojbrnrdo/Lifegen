// Fictional Filipino-style names for the isolated demo; these are not a real roster.
const FIRST = {
  boys: ['Miguel','Daniel','Joshua','Gabriel','Paolo','Rafael','Anton','Nathan','Jared','Francis','Samuel','Ethan','Mark Anthony','Christian','Michael','Jose Mari','Ramon','Angelo','Benedict','Carlo','Dominic','Emmanuel','Harvey','Ian','Jerome','Kevin','Lorenzo','Marvin','Nathaniel','Oliver','Patrick','Quincy','Timothy','Victor','Wesley','Xander','Zachary','Adrian','Bryan','Cedric','Dennis','Edward','Ferdinand','Gerald','Hector','Ivan','Jomar','Kenneth','Leonardo','Melvin','Noel','Oscar','Philip','Rico','Salvador','Tristan','Vincent','Warren'],
  girls: ['Angela','Sofia','Hannah','Nicole','Andrea','Bea','Joy','Patricia','Mika','Camille','Ruth','Kyla','Maria Angelica','Juliana','Rhea','Kristine','Angeline','Maricris','Jasmine','Lorraine','Bernadette','Charmaine','Dianne','Elaine','Ferdilyn','Grace Ann','Hazel','Ivy','Joanna','Karen','Lovely','Maureen','Nadine','Olivia','Pauline','Queenie','Rochelle','Sheena','Tricia','Venus','Wendy','Yvonne','Abigail','Bianca','Carla','Danica','Erika Mae','Faith','Gillian','Isabel','Janice','Katrina','Liza Marie','Michelle','Nikki','Odette','Precious','Rachelle','Samantha','Tanya','Veronica','Wilma','Yvette','Zara'],
};
const LAST = ['Reyes','Santos','Cruz','Bautista','Ocampo','Garcia','Mendoza','Torres','Flores','Ramos','Villanueva','Aquino','Castillo','Dela Cruz','Navarro','Salazar','Mercado','Pascual','Alvarez','Domingo','Esguerra','Fajardo','Gonzales','Hernandez','Ibarra','Jimenez','Lopez','Magbanua','Nolasco','Ortega','Paredes','Quiambao','Rivera','Soriano','Tolentino','Valdez'];
const key = (first, last) => `${first} ${last}`.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

// Avoid duplicates within this run and against all existing people. If the pool
// is exhausted, fail rather than silently create numbered or duplicate names.
export function demoNameAllocator(existingPeople = []) {
  const used = new Set(existingPeople.map(person => key(person.first_name || '', person.last_name || '')));
  const cursors = { boys: 0, girls: 0 };
  return gender => {
    const firstNames = FIRST[gender];
    if (!firstNames) throw new Error('Unknown demo Cell gender.');
    const limit = firstNames.length * LAST.length;
    while (cursors[gender] < limit) {
      const i = cursors[gender]++;
      const first = firstNames[i % firstNames.length];
      const last = LAST[(Math.floor(i / firstNames.length) + i % firstNames.length) % LAST.length];
      const full = key(first, last);
      if (!used.has(full)) { used.add(full); return { first, last }; }
    }
    throw new Error('The demo name pool is exhausted; no members were added.');
  };
}
