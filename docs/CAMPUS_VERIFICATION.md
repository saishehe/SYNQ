# Campus Verification Checklist

For: anyone who can confirm facts about the BITS Pilani Hyderabad campus. **The main questions were answered on 31 Dec 2026, and the campus map was built from the answers.** The tables below list what is still open.

## Answers from the team, 31 Dec 2026

| # | Question | Answer | On the map |
|---|---|---|---|
| 1 | Official building names | The names given here are correct | All named places are shown and can be searched |
| 2 | Hostels | The names are correct. **DOSH decides** which hostels take guests | DOSH now manages accommodation |
| 3 | Auditorium and pro-shows | The auditorium has no official name. Pro-shows are at **Library Lawns** | Shown as "Auditorium". Library Lawns is shown beside the Library, because its edges are not known |
| 4 | Gates | Visitors can use any gate | Both mapped gates are shown, by number |
| 5 | Registration, medical help, food stalls and the rest | All at **LTC Lobby, F Block** | Shown there. A stall can be given its own place |
| 6 | Layout of the drawing | Correct | Used as it is |
| 7 | Paths | Visitors can use any path. During a pro-show DOSH keeps some routes for some people | DOSH keeps routes on the map |

### Still not confirmed

- **Floor counts.** The map has a few from volunteers and marks them. All other buildings are drawn at one made-up height and say so.
- The exact area of Library Lawns, and whether the open-air stage **V02** is on it.
- Names of the gates, and any gate missing from the map.
- Washrooms, visitor parking, ramps, lifts and step-free routes. The map never calls a route step-free.
- Buildings without a name (section 10). They are drawn plainly and are not in the search.

To add an answer: put it in `scripts/campus/answers.json`, run `python3 scripts/campus/build.py`, then `npm run db:seed`.

## About the tables

The "Map says" columns come from OpenStreetMap (30 Dec 2026, © OpenStreetMap contributors, ODbL). Volunteers wrote them and they may be wrong or old. They are here so you can correct something rather than start from nothing.

## How to answer

1. Open the numbered drawing: [campus-reference.svg](campus-reference.svg). Each number is used in the tables below.
2. Fill in the tables, or just reply in chat by number, for example "A01 correct, 3 floors. B45 is …".
3. Write **OK** when the map is right, the correction when it is wrong, and leave it **blank** if you do not know. Blank items stay marked "Unverified" and are never guessed.
4. Say who confirmed it in the [sign-off](#sign-off).

### Shortest useful answer

Answered on 31 Dec, except floor counts and gate names:

1. Official names and floor counts of the academic blocks (section 2).
2. Which hostel is which, and which buildings host guests (section 3).
3. The auditorium's official name, and where pro-shows happen (section 4).
4. The gates visitors use, with names (section 5).
5. Where registration, medical help, security and food stalls will be (section 6).
6. Whether the drawing's layout is right (section 8).
7. Which paths visitors may use (section 9).

## 1. Official building names

Buildings with a name on the map that are not in sections 2 to 4:

| No. | Map says |  | Official name | Floors | Show to visitors? |
| --- | --- | --- | --- | --- | --- |
| B04 | Goutham Cafe | [map](https://www.openstreetmap.org/way/1446078145) |  |  |  |
| B11 | Dining Hall 2 | [map](https://www.openstreetmap.org/way/360815461) |  |  |  |
| B18 | Wich Please | [map](https://www.openstreetmap.org/way/1577473676) |  |  |  |
| B20 | Chai Coffee Company | [map](https://www.openstreetmap.org/way/1577473678) |  |  |  |
| B22 | Cold Labs | [map](https://www.openstreetmap.org/way/1577473677) |  |  |  |
| B37 | Central Workshop | [map](https://www.openstreetmap.org/way/360815474) |  |  |  |
| B40 | Nalini Kurra Wind Tunnel Facility | [map](https://www.openstreetmap.org/way/1393014936) |  |  |  |
| B47 | Bits & Bytes | [map](https://www.openstreetmap.org/way/1447217176) |  |  |  |
| B55 | Yummpys | [map](https://www.openstreetmap.org/way/1447217174) |  |  |  |
| B62 | Dining Hall 1 | [map](https://www.openstreetmap.org/way/360815466) |  |  |  |
| B64 | Conaught Place | [map](https://www.openstreetmap.org/relation/5372150) |  |  |  |
| B66 | Medical Center | [map](https://www.openstreetmap.org/way/360815477) |  |  |  |
| B72 | Student Activity Center (2 floors) | [map](https://www.openstreetmap.org/relation/5372157) |  |  |  |

Is any building on the drawing demolished, or is a new one missing?

| Building | Demolished or missing | Where |
|---|---|---|
|  |  |  |
|  |  |  |

## 2. Academic blocks and floor counts

The map has eleven block labels. It draws them inside two large outlines: **B12** (no name) and **B05** ("New Academic Block").

| No. | Map says | Drawn inside | Floors (map) |  | Official name | Actual floors | Used for ATMOS? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A01 | Block-A | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988735) |  |  |  |
| A02 | Block-B | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988734) |  |  |  |
| A03 | Block-C | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988733) |  |  |  |
| A04 | Block-D | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988732) |  |  |  |
| A05 | Block-E | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988731) |  |  |  |
| A06 | Block-F | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988730) |  |  |  |
| A07 | Block-G | B12 | not mapped | [map](https://www.openstreetmap.org/node/13616988729) |  |  |  |
| A08 | Block-H | B05 | 3 | [map](https://www.openstreetmap.org/node/13417576361) |  |  |  |
| A09 | Block-I | B05 | 3 | [map](https://www.openstreetmap.org/node/13417576360) |  |  |  |
| A10 | Block-J | B05 | 2 | [map](https://www.openstreetmap.org/node/13417576359) |  |  |  |
| A11 | Block-K | B05 | 2 | [map](https://www.openstreetmap.org/node/13417576358) |  |  |  |

| Question | Answer |
|---|---|
| Is B12 one connected building containing blocks A to G? |  |
| Is B05 one connected building containing blocks H to K? What is it called? |  |
| **B45** is mapped as "university" but also tagged as a water storage tank ([map](https://www.openstreetmap.org/way/360815484)). What is it? |  |
| Is any academic block missing? |  |
| Rooms Controlz can book: block, room, floor, capacity (attach a list if you have one) |  |

## 3. Hostels and accommodation

| No. | Map says | Floors (map) |  | Official name | Actual floors | Hosts guests during ATMOS? |
| --- | --- | --- | --- | --- | --- | --- |
| B06 | Valmiki Bhavan | 4 | [map](https://www.openstreetmap.org/relation/19222558) |  |  |  |
| B13 | Shankar Bhavan | not mapped | [map](https://www.openstreetmap.org/relation/5372149) |  |  |  |
| B15 | Vishwakarma Bhavan | 4 | [map](https://www.openstreetmap.org/relation/19221996) |  |  |  |
| B21 | Vyas Bhavan | 5 | [map](https://www.openstreetmap.org/relation/5372148) |  |  |  |
| B67 | Gautam Bhavan | not mapped | [map](https://www.openstreetmap.org/way/1259626110) |  |  |  |
| B70 | Malviya Bhavan | not mapped | [map](https://www.openstreetmap.org/way/1393072296) |  |  |  |

Two dormitory outlines have no name of their own. The map puts three hostel labels inside each:

| No. | Label on the map | Drawn inside |  | Correct? | Actual floors | Hosts guests during ATMOS? |
| --- | --- | --- | --- | --- | --- | --- |
| H01 | Krishna Bhavan | B58 | [map](https://www.openstreetmap.org/node/9276074469) |  |  |  |
| H03 | Ram Bhavan | B58 | [map](https://www.openstreetmap.org/node/9276074470) |  |  |  |
| H05 | Ganga Bhavan | B58 | [map](https://www.openstreetmap.org/node/9276074471) |  |  |  |
| H02 | Gandhi Bhavan | B65 | [map](https://www.openstreetmap.org/node/9276074474) |  |  |  |
| H04 | Budh Bhavan | B65 | [map](https://www.openstreetmap.org/node/9276074473) |  |  |  |
| H06 | Meera Bhavan | B65 | [map](https://www.openstreetmap.org/node/9276074472) |  |  |  |

| Question | Answer |
|---|---|
| Are B58 and B65 each one building, or three hostels side by side? |  |
| Is any hostel, guest house or faculty housing missing from the list? |  |
| Which buildings will host outside guests, and how many people each? |  |
| Which hostels must **not** be named or shown to guests? |  |

## 4. Auditoriums and pro-show grounds

| No. | Map says |  | Official name | Used for (pro-show, event, not used) | Capacity |
| --- | --- | --- | --- | --- | --- |
| B07 | BPHC Auditorium (also "BITS Pilani Hyderabad Auditorium") | [map](https://www.openstreetmap.org/relation/19224287) |  |  |  |
| V02 | open-air stage, no name | [map](https://www.openstreetmap.org/way/1447217179) |  |  |  |
| V03 | amphitheatre, no name | [map](https://www.openstreetmap.org/way/1393072299) |  |  |  |
| V05 | grass ground, no name | [map](https://www.openstreetmap.org/way/1577473683) |  |  |  |
| V07 | open-air stage, no name | [map](https://www.openstreetmap.org/way/1393185234) |  |  |  |
| V08 | Old Football ground | [map](https://www.openstreetmap.org/way/625369999) |  |  |  |
| V10 | grass ground, no name | [map](https://www.openstreetmap.org/way/1434644551) |  |  |  |
| V16 | Bleachers | [map](https://www.openstreetmap.org/way/1393041462) |  |  |  |
| V20 | running track, no name | [map](https://www.openstreetmap.org/relation/19221919) |  |  |  |
| V21 | New Football Ground | [map](https://www.openstreetmap.org/way/1393041453) |  |  |  |
| V25 | BPHC Criket Ground | [map](https://www.openstreetmap.org/way/1005389706) |  |  |  |

| Question | Answer |
|---|---|
| Is there more than one auditorium? |  |
| Where do pro-shows take place, and how many people may enter? |  |
| Is any other ground or hall used for the fest? |  |

## 5. Gates and entry points

The map has two gates, both without a name and marked private, close to three guard houses (B01, B02, B03).

| No. | Where |  | Official name | People, vehicles or both | Open to visitors during ATMOS? |
| --- | --- | --- | --- | --- | --- |
| G01 | 4 m from B01 | [map](https://www.openstreetmap.org/node/13418390287) |  |  |  |
| G02 | 3 m from B02 | [map](https://www.openstreetmap.org/node/10784138238) |  |  |  |

Add every other gate, and each pro-show entrance:

| Name | Nearest numbered item | People, vehicles or both | Open to visitors during ATMOS? |
|---|---|---|---|
|  |  |  |  |
|  |  |  |  |
|  |  |  |  |

Are B01, B02 and B03 the main gate's guard houses? Answer:

## 6. Food stalls, registration, medical and security

The map cannot know fest arrangements. Give a building number, or "between … and …".

| Place | Location | Hours |
|---|---|---|
| Fest food stall area |  |  |
| Registration counters |  |  |
| DOSM wallet counters |  |  |
| Help counter |  |  |
| Medical help (the map names **B66** "Medical Center") |  |  |
| Security control point |  |  |
| Other security posts |  |  |
| Lost and found |  |  |
| Emergency assembly points |  |  |

Permanent food outlets on the map. Mark which are open to visitors:

| No. | Map says | Where |  | Still there? Correct name | Open to visitors? |
| --- | --- | --- | --- | --- | --- |
| F01 | Domino's | 16 m from B08 | [map](https://www.openstreetmap.org/way/1577473681) |  |  |
| F02 | Nescafe | 19 m from B15 | [map](https://www.openstreetmap.org/way/1485270806) |  |  |
| F03 | Protein Isle | 6 m from B22 | [map](https://www.openstreetmap.org/node/14364913912) |  |  |
| F04 | Subway | 15 m from B47 | [map](https://www.openstreetmap.org/way/1577473675) |  |  |
| F05 | Diamond Eatery | 5 m from B55 | [map](https://www.openstreetmap.org/way/1447217175) |  |  |
| F06 | Vijayvahini Fast Foods | 13 m from B61 | [map](https://www.openstreetmap.org/node/13204169693) |  |  |
| F07 | Amul | 13 m from B61 | [map](https://www.openstreetmap.org/node/14364913907) |  |  |
| F08 | Hotspot | 18 m from B61 | [map](https://www.openstreetmap.org/node/13204169692) |  |  |

Food outlets drawn as buildings (B04, B18, B20, B22, B47, B55) are in section 1.

## 7. Parking, washrooms and landmarks

**Parking.** All six areas are marked private on the map.

| No. | Where |  | Name | Visitors may park? Vehicle type |
| --- | --- | --- | --- | --- |
| K01 | 23 m from B05 | [map](https://www.openstreetmap.org/way/1462767710) |  |  |
| K02 | 11 m from B12 | [map](https://www.openstreetmap.org/way/1393185236) |  |  |
| K03 | 22 m from B05 | [map](https://www.openstreetmap.org/way/1446346882) |  |  |
| K04 | 21 m from B05 | [map](https://www.openstreetmap.org/way/1446346881) |  |  |
| K05 | 11 m from B05 | [map](https://www.openstreetmap.org/way/1446346880) |  |  |
| K06 | 17 m from B45 | [map](https://www.openstreetmap.org/way/1393072297) |  |  |

**Public washrooms.** The map has none.

| Building or nearest number | Floor | Accessible? | Open to visitors? |
|---|---|---|---|
|  |  |  |  |
|  |  |  |  |
|  |  |  |  |

**Landmarks**

| No. | Map says |  | Correct name | Useful for directions? |
| --- | --- | --- | --- | --- |
| L01 | fountain, no name | [map](https://www.openstreetmap.org/way/1462868032) |  |  |
| L02 | Library BPHC | [map](https://www.openstreetmap.org/way/625370000) |  |  |
| L03 | Philosopher's Stone | [map](https://www.openstreetmap.org/node/13418390278) |  |  |
| L04 | Klen Laundroworks | [map](https://www.openstreetmap.org/way/1577473680) |  |  |
| L05 | LTC Lobby | [map](https://www.openstreetmap.org/node/12895283879) |  |  |
| L06 | Rock Garden | [map](https://www.openstreetmap.org/way/362567201) |  |  |
| L07 | park, no name | [map](https://www.openstreetmap.org/way/362567199) |  |  |
| L08 | Infinity Pool | [map](https://www.openstreetmap.org/way/625370001) |  |  |

Which landmarks do people really use when giving directions? Answer:

**Courts and sports areas** not listed in section 4:

| No. | Map says |  | Correct name | Used during ATMOS? |
| --- | --- | --- | --- | --- |
| V01 | Chess Courtyard | [map](https://www.openstreetmap.org/way/1446078146) |  |  |
| V04 | badminton court or pitch, no name | [map](https://www.openstreetmap.org/way/1577473684) |  |  |
| V06 | volleyball court or pitch, no name | [map](https://www.openstreetmap.org/way/1577473682) |  |  |
| V09 | badminton court or pitch, no name | [map](https://www.openstreetmap.org/way/1434644553) |  |  |
| V11 | badminton court or pitch, no name | [map](https://www.openstreetmap.org/way/1434644552) |  |  |
| V12 | volleyball court or pitch, no name | [map](https://www.openstreetmap.org/way/1259626109) |  |  |
| V13 | volleyball court or pitch, no name | [map](https://www.openstreetmap.org/way/1259626108) |  |  |
| V14 | tennis court or pitch, no name | [map](https://www.openstreetmap.org/way/756460934) |  |  |
| V15 | tennis court or pitch, no name | [map](https://www.openstreetmap.org/way/756460933) |  |  |
| V17 | kho kho, throwball, soccer court or pitch, no name | [map](https://www.openstreetmap.org/way/1393041470) |  |  |
| V18 | basketball court or pitch, no name | [map](https://www.openstreetmap.org/way/756460936) |  |  |
| V19 | basketball court or pitch, no name | [map](https://www.openstreetmap.org/way/756460935) |  |  |
| V22 | Swimming Pool | [map](https://www.openstreetmap.org/way/1393041459) |  |  |
| V23 | swimming pool | [map](https://www.openstreetmap.org/way/1393041458) |  |  |
| V24 | Cricket Nets | [map](https://www.openstreetmap.org/way/1393041460) |  |  |

## 8. Building positions and connections

Compare the drawing with the campus.

| Question | Answer |
|---|---|
| Is the overall layout right? List numbers that are in the wrong place or have the wrong shape |  |
| Is north at the top correct for the campus as you know it? |  |

These outlines touch or nearly touch on the map. Can people walk between them indoors?

| Pair | Connected? How (corridor, bridge, shared wall only) | On which floors |
| --- | --- | --- |
| B06 Valmiki Bhavan – B13 Shankar Bhavan |  |  |
| B07 BPHC Auditorium – B12 no name |  |  |
| B15 Vishwakarma Bhavan – B21 Vyas Bhavan |  |  |
| B65 no name – B67 Gautam Bhavan |  |  |
| B65 no name – B70 Malviya Bhavan |  |  |

The map has **no** bridges or corridors. Add every covered link between buildings:

| From | To | Type (bridge, corridor, covered path) | Floor |
|---|---|---|---|
|  |  |  |  |
|  |  |  |  |
|  |  |  |  |

## 9. Walking paths and accessibility

The map has 69 road pieces, 49 footpath pieces and 7 sets of steps. 59 pieces are marked private. It says **nothing** about ramps, lifts, wheelchair access or which routes are step-free, so ATMOS will not call any route accessible until you confirm it.

| Question | Answer |
|---|---|
| Which roads or paths are closed to visitors? |  |
| Which will be closed or one-way during ATMOS? |  |
| Which are not lit at night? |  |
| Which routes are step-free from end to end? |  |
| Which buildings have ramps, and at which entrance? |  |
| Which buildings have lifts? |  |

Steps on the map: 4 m from B72 ([map](https://www.openstreetmap.org/way/1393041472)), 31 m from B15 ([map](https://www.openstreetmap.org/way/1393045911)), 26 m from B06 ([map](https://www.openstreetmap.org/way/1393072294)), 13 m from B05 ([map](https://www.openstreetmap.org/way/1462767715)), 6 m from B05 ([map](https://www.openstreetmap.org/way/1462767716)), 11 m from B05 ([map](https://www.openstreetmap.org/way/1462767719)), 7 m from B05 ([map](https://www.openstreetmap.org/way/1462767720)). Is there a ramp beside any of them? Answer:

Walk these routes once and note the path taken, steps and anything blocked:

| Route | Path taken | Step-free? | Minutes |
|---|---|---|---|
| Visitors' gate to registration |  |  |  |
| Visitors' gate to the pro-show ground |  |  |  |
| Guest accommodation to the auditorium |  |  |  |
| Academic blocks to the food stalls |  |  |  |
| Pro-show ground to medical help |  |  |  |

## 10. Buildings with no name on the map

Only fill in those that matter for the fest. Unnamed buildings will be drawn as plain outlines.

| No. |  | Name or purpose | Floors |
| --- | --- | --- | --- |
| B08 | [map](https://www.openstreetmap.org/way/1577473679) |  |  |
| B09 | [map](https://www.openstreetmap.org/way/360815485) |  |  |
| B10 | [map](https://www.openstreetmap.org/way/1529156763) |  |  |
| B14 | [map](https://www.openstreetmap.org/way/1529156764) |  |  |
| B16 | [map](https://www.openstreetmap.org/way/360815494) |  |  |
| B17 | [map](https://www.openstreetmap.org/way/1529156765) |  |  |
| B19 | [map](https://www.openstreetmap.org/way/360815491) |  |  |
| B23 | [map](https://www.openstreetmap.org/way/360815492) |  |  |
| B24 | [map](https://www.openstreetmap.org/way/360815502) |  |  |
| B25 | [map](https://www.openstreetmap.org/way/360815493) |  |  |
| B26 | [map](https://www.openstreetmap.org/way/360815490) |  |  |
| B27 | [map](https://www.openstreetmap.org/way/360815465) |  |  |
| B28 | [map](https://www.openstreetmap.org/way/360815488) |  |  |
| B29 | [map](https://www.openstreetmap.org/way/360815472) |  |  |
| B30 | [map](https://www.openstreetmap.org/way/360815489) |  |  |
| B31 | [map](https://www.openstreetmap.org/way/360815497) |  |  |
| B32 | [map](https://www.openstreetmap.org/way/360815470) |  |  |
| B33 | [map](https://www.openstreetmap.org/way/360815500) |  |  |
| B34 | [map](https://www.openstreetmap.org/way/360815501) |  |  |
| B35 | [map](https://www.openstreetmap.org/way/360815471) |  |  |
| B36 | [map](https://www.openstreetmap.org/way/360815503) |  |  |
| B38 | [map](https://www.openstreetmap.org/way/360815464) |  |  |
| B39 | [map](https://www.openstreetmap.org/way/360815469) |  |  |
| B41 | [map](https://www.openstreetmap.org/way/360815498) |  |  |
| B42 | [map](https://www.openstreetmap.org/way/360815463) |  |  |
| B43 | [map](https://www.openstreetmap.org/way/360815496) |  |  |
| B44 | [map](https://www.openstreetmap.org/way/360815467) |  |  |
| B46 | [map](https://www.openstreetmap.org/way/360815483) |  |  |
| B48 | [map](https://www.openstreetmap.org/way/360815504) |  |  |
| B49 | [map](https://www.openstreetmap.org/way/360815468) |  |  |
| B50 | [map](https://www.openstreetmap.org/way/360815499) |  |  |
| B51 | [map](https://www.openstreetmap.org/way/360815486) |  |  |
| B52 | [map](https://www.openstreetmap.org/way/360815473) |  |  |
| B53 | [map](https://www.openstreetmap.org/way/360815479) |  |  |
| B54 | [map](https://www.openstreetmap.org/way/360815482) |  |  |
| B56 | [map](https://www.openstreetmap.org/way/360815481) |  |  |
| B57 | [map](https://www.openstreetmap.org/way/360815478) |  |  |
| B59 | [map](https://www.openstreetmap.org/way/360815476) |  |  |
| B60 | [map](https://www.openstreetmap.org/way/360815480) |  |  |
| B61 | [map](https://www.openstreetmap.org/way/360815495) |  |  |
| B63 | [map](https://www.openstreetmap.org/way/360815475) |  |  |
| B68 | [map](https://www.openstreetmap.org/way/360815487) |  |  |
| B69 | [map](https://www.openstreetmap.org/way/360815462) |  |  |
| B71 | [map](https://www.openstreetmap.org/way/360815787) |  |  |
| B73 | [map](https://www.openstreetmap.org/way/1393041468) |  |  |
| B74 | [map](https://www.openstreetmap.org/way/360815786) |  |  |

## Sign-off

| Sections | Confirmed by | Role | Date |
|---|---|---|---|
| 1–4 Buildings and venues (names and use, not floors) | ATMOS team, in chat |  | 31 Dec 2026 |
| 5–7 Gates and services (use, not gate names, parking or washrooms) | ATMOS team, in chat |  | 31 Dec 2026 |
| 8–9 Layout and paths (not accessibility) | ATMOS team, in chat |  | 31 Dec 2026 |
