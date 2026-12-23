-- Every Saturday in March and April 2027. Easter Sunday is 28 March.
INSERT INTO date_options (day, time) VALUES
  ('2027-03-06', '12:00'), ('2027-03-13', '12:00'), ('2027-03-20', '12:00'), ('2027-03-27', '12:00'),
  ('2027-04-03', '12:00'), ('2027-04-10', '12:00'), ('2027-04-17', '12:00'), ('2027-04-24', '12:00');

-- A classic påskefrokost. The number is how many people can bring each thing.
INSERT INTO food_items (kind, title, capacity) VALUES
  ('mad', 'Marinerede sild med løg og kapers', 1),
  ('mad', 'Karrysild', 1),
  ('mad', 'Æg og rejer', 1),
  ('mad', 'Skidne æg (æg i sennepssovs)', 1),
  ('mad', 'Gravad laks med rævesovs', 1),
  ('mad', 'Fiskefileter med remoulade', 2),
  ('mad', 'Tarteletter med høns i asparges', 2),
  ('mad', 'Frikadeller', 2),
  ('mad', 'Lammekølle', 1),
  ('mad', 'Lun leverpostej med bacon', 1),
  ('mad', 'Hønsesalat', 1),
  ('mad', 'Kartoffelsalat', 1),
  ('mad', 'Grøn salat', 1),
  ('mad', 'Rugbrød, flutes og smør', 2),
  ('mad', 'Ostebord', 2),
  ('mad', 'Citronfromage', 1),
  ('mad', 'Påskekage', 1),
  ('mad', 'Påskeæg og chokolade', 4),
  ('drikke', 'Påskebryg', 4),
  ('drikke', 'Snaps', 3),
  ('drikke', 'Vin', 3),
  ('drikke', 'Sodavand og vand', 3),
  ('drikke', 'Alkoholfri øl', 2),
  ('drikke', 'Kaffe og te', 1);
